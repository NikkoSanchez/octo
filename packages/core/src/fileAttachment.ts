import { newID } from "./ids";

/**
 * A file the user attached to a message. Small UTF-8 text files carry their contents, captured when
 * attached, so the agent receives them inside the prompt regardless of its sandbox. Any other file
 * (binary, or text too large to include) is passed by its absolute path for the agent to read with
 * its own tools, under its own permissions.
 */
export interface FileAttachment {
  id: string;
  name: string;
  /** Absolute path the user chose. */
  path: string;
  /** Bytes on disk when attached. */
  size: number;
  /** UTF-8 contents captured when attached; absent when the file is passed by path. */
  text?: string;
}

/** Files (other than images) per message. */
export const FILE_ATTACHMENT_LIMIT = 10;
/** A text file up to this size is included in the message. */
export const FILE_TEXT_LIMIT = 256 * 1024;
/** Included text per message; beyond it, further text files are passed by path. */
export const FILE_TEXT_TOTAL_LIMIT = 1024 * 1024;
/** Larger files are refused: no agent can usefully read them from a chat message. */
export const FILE_SIZE_LIMIT = 512 * 1024 * 1024;
/** Extensions decoded as images and attached with a preview, as pasted screenshots are. */
export const IMAGE_EXTENSIONS: readonly string[] = ["png", "jpg", "jpeg", "gif", "webp", "heic", "tif", "tiff", "bmp"];

export function isImagePath(path: string): boolean {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") && IMAGE_EXTENSIONS.includes(path.slice(dot + 1).toLowerCase());
}

export function makeFileAttachment(fields: Omit<FileAttachment, "id">): FileAttachment {
  return { id: newID(), ...fields };
}

/**
 * The text of a file, or undefined when it is not UTF-8 text. NUL bytes mark binary data even when
 * they decode; a byte-order mark is dropped.
 */
export function decodeTextFile(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

export function byteCountLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024, unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${value < 10 ? value.toFixed(1).replace(/\.0$/, "") : Math.round(value)} ${units[unit]}`;
}

/** What the attachment delivers, for chips and tooltips. */
export function fileAttachmentDetail(file: FileAttachment): string {
  return file.text !== undefined
    ? `${byteCountLabel(file.size)} · contents included`
    : `${byteCountLabel(file.size)} · sent by path; the agent reads it from disk`;
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export function filePromptContext(file: FileAttachment): string {
  const open = `<attached_file name="${attribute(file.name)}" path="${attribute(file.path)}" size="${file.size}">`;
  return file.text !== undefined
    ? [open, "Contents captured when attached; the file on disk may have changed since.", file.text, "</attached_file>"].join("\n")
    : [open, "Contents not included. Read the file from this path with your tools if you need it.", "</attached_file>"].join("\n");
}
