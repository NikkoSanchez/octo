import { constants, promises as fs } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { byteCountLabel, decodeTextFile, FILE_SIZE_LIMIT, FILE_TEXT_LIMIT, makeFileAttachment, type FileAttachment } from "@octo/core";

function readFailure(name: string, error: unknown): Error {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOENT" || code === "ENOTDIR") return new Error(`${name} no longer exists.`);
  if (code === "EACCES" || code === "EPERM") return new Error(`${name} could not be read: Octo doesn't have permission to open it.`);
  return new Error(`${name} could not be read: ${(error as Error).message}`);
}

/**
 * Reads a file the user chose for a message. UTF-8 text up to `FILE_TEXT_LIMIT` that fits in
 * `textBudget` bytes is captured; anything else is passed by path. Folders, devices and other
 * non-regular files are refused, as are files over `FILE_SIZE_LIMIT`.
 */
export async function readFileAttachment(path: string, textBudget: number): Promise<FileAttachment> {
  if (!isAbsolute(path)) throw new Error("Only files on disk can be attached. Save the item as a file first.");
  const name = basename(path);
  let info;
  try { info = await fs.stat(path); } catch (error) { throw readFailure(name, error); }
  if (info.isDirectory()) throw new Error(`${name} is a folder. Attach the files inside it instead.`);
  if (!info.isFile()) throw new Error(`${name} is not a regular file and can't be attached.`);
  if (info.size > FILE_SIZE_LIMIT) throw new Error(`${name} is too large to attach (${byteCountLabel(info.size)}; the limit is ${byteCountLabel(FILE_SIZE_LIMIT)}).`);
  const byPath = makeFileAttachment({ name, path, size: info.size });
  if (info.size > FILE_TEXT_LIMIT || info.size > textBudget) return byPath;

  // Non-blocking, so a file replaced by a FIFO after the check can't stall the import.
  let handle;
  try { handle = await fs.open(path, constants.O_RDONLY | constants.O_NONBLOCK); } catch (error) { throw readFailure(name, error); }
  let regular = false, bytes: Buffer = Buffer.alloc(0);
  try {
    regular = (await handle.stat()).isFile();
    if (regular) bytes = await readPrefix(handle, FILE_TEXT_LIMIT + 1);
  } catch (error) {
    throw readFailure(name, error);
  } finally {
    await handle.close();
  }
  if (!regular) throw new Error(`${name} is not a regular file and can't be attached.`);
  // The file may have grown past the limit since it was checked.
  if (bytes.length > FILE_TEXT_LIMIT || bytes.length > textBudget) return { ...byPath, size: Math.max(bytes.length, info.size) };
  const text = decodeTextFile(bytes);
  return text === undefined ? { ...byPath, size: bytes.length } : { ...byPath, size: bytes.length, text };
}

async function readPrefix(handle: fs.FileHandle, limit: number): Promise<Buffer> {
  const buffer = Buffer.alloc(limit);
  let length = 0;
  while (length < limit) {
    const { bytesRead } = await handle.read(buffer, length, limit - length, length);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  return buffer.subarray(0, length);
}
