import { execFileSync } from "node:child_process";
import { mkdirSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FILE_ATTACHMENT_LIMIT, FILE_SIZE_LIMIT, FILE_TEXT_LIMIT, filePromptContext } from "@octo/core";
import { readFileAttachment } from "../fileAttachments";
import { makeStore, PNG_1x1, QueueHarness, removeRoot, settle, temporaryRoot } from "./fixtures";

const roots: string[] = [];
const root = () => { const r = temporaryRoot(); roots.push(r); return r; };
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

function write(directory: string, name: string, content: string | Buffer): string {
  const path = join(directory, name);
  writeFileSync(path, content);
  return path;
}

describe("readFileAttachment", () => {
  it("includes small UTF-8 text and passes anything else by path", async () => {
    const directory = root();
    const notes = await readFileAttachment(write(directory, "notes.md", "# Notes\nhello 🐙\n"), Infinity);
    expect(notes).toMatchObject({ name: "notes.md", path: join(directory, "notes.md"), size: Buffer.byteLength("# Notes\nhello 🐙\n"), text: "# Notes\nhello 🐙\n" });
    const binary = await readFileAttachment(write(directory, "data.bin", Buffer.from([1, 0, 2, 255])), Infinity);
    expect(binary).toMatchObject({ name: "data.bin", size: 4 });
    expect(binary.text).toBeUndefined();
    const large = await readFileAttachment(write(directory, "large.log", "x".repeat(FILE_TEXT_LIMIT + 1)), Infinity);
    expect(large).toMatchObject({ size: FILE_TEXT_LIMIT + 1 });
    expect(large.text).toBeUndefined();
    const exact = await readFileAttachment(write(directory, "exact.txt", "y".repeat(FILE_TEXT_LIMIT)), Infinity);
    expect(exact.text?.length).toBe(FILE_TEXT_LIMIT);
    // Text beyond the message's remaining budget goes by path too.
    const overBudget = await readFileAttachment(join(directory, "notes.md"), 4);
    expect(overBudget.text).toBeUndefined();
    expect((await readFileAttachment(write(directory, "empty.txt", ""), 0)).text).toBe("");
  });

  it("refuses folders, missing, special, oversized and relative paths with a clear message", async () => {
    const directory = root();
    mkdirSync(join(directory, "folder"));
    await expect(readFileAttachment(join(directory, "folder"), Infinity)).rejects.toThrow("folder is a folder. Attach the files inside it instead.");
    await expect(readFileAttachment(join(directory, "gone.txt"), Infinity)).rejects.toThrow("gone.txt no longer exists.");
    execFileSync("mkfifo", [join(directory, "pipe")]);
    await expect(readFileAttachment(join(directory, "pipe"), Infinity)).rejects.toThrow("pipe is not a regular file and can't be attached.");
    // Sparse, so the test doesn't write half a gigabyte.
    const huge = write(directory, "disk.img", "");
    truncateSync(huge, FILE_SIZE_LIMIT + 1);
    await expect(readFileAttachment(huge, Infinity)).rejects.toThrow("disk.img is too large to attach (512 MB; the limit is 512 MB).");
    truncateSync(huge, 2 * FILE_SIZE_LIMIT);
    await expect(readFileAttachment(huge, Infinity)).rejects.toThrow("disk.img is too large to attach (1 GB; the limit is 512 MB).");
    truncateSync(huge, FILE_SIZE_LIMIT);
    expect((await readFileAttachment(huge, Infinity)).text).toBeUndefined();
    await expect(readFileAttachment("notes.md", Infinity)).rejects.toThrow("Only files on disk can be attached.");
  });
});

describe("AppStore file attachments", () => {
  async function fixture() {
    const directory = root();
    const harness = new QueueHarness();
    const { store, platform } = await makeStore(directory, { harness });
    return { store, platform, harness, directory, id: store.thread!.id };
  }

  it("attaches picked files and images to the draft and sends them with the message", async () => {
    const { store, platform, harness, directory, id } = await fixture();
    platform.chosen = [write(directory, "notes.md", "remember this"), write(directory, "report.pdf", Buffer.from("%PDF-1.7\0binary")), write(directory, "shot.png", PNG_1x1)];
    await store.chooseFiles(id);
    const draft = store.draft(id);
    expect(draft.files.map((f) => [f.name, f.text])).toEqual([["notes.md", "remember this"], ["report.pdf", undefined]]);
    expect(draft.images.map((i) => i.name)).toEqual(["shot.png"]);
    expect(store.s.importingFiles).toEqual([]);
    expect(store.s.error).toBeUndefined();
    expect(store.thread!.messages).toEqual([]);

    // Files alone are enough to send.
    store.removeDraftImage(id, draft.images[0].id);
    expect(store.canSend(id, "")).toBe(true);
    expect(await store.send(id, "")).toBe(true); await settle();
    expect(harness.sent).toEqual(["\n\nAttached files:\n" + draft.files.map(filePromptContext).join("\n\n")]);
    expect(harness.sent[0]).toContain("remember this");
    expect(harness.sent[0]).toContain(`path="${join(directory, "report.pdf")}"`);
    expect(store.thread!.messages[0].files).toEqual(draft.files);
    expect(store.draft(id).files).toEqual([]);
    await store.shutdown();
  });

  it("reports duplicates, folders, non-files and limits together and keeps the rest", async () => {
    const { store, directory, id } = await fixture();
    const notes = write(directory, "notes.md", "a");
    mkdirSync(join(directory, "folder"));
    await store.importFiles([notes, notes], id);
    expect(store.draft(id).files.length).toBe(1);
    expect(store.s.error).toBeUndefined();

    const shot = write(directory, "shot.png", PNG_1x1);
    const copy = write(directory, "copy.png", PNG_1x1);
    await store.importFiles([notes, join(directory, "folder"), "", shot, copy, write(directory, "other.txt", "b")], id);
    expect(store.draft(id).files.map((f) => f.name)).toEqual(["notes.md", "other.txt"]);
    expect(store.draft(id).images.map((i) => i.name)).toEqual(["shot.png"]);
    expect(store.s.error).toBe([
      "Some files were not attached:",
      "• notes.md is already attached.",
      "• folder is a folder. Attach the files inside it instead.",
      "• Only files on disk can be attached. Save the item as a file first.",
      "• copy.png is already attached.",
    ].join("\n"));
    store.dismissError();

    const many = Array.from({ length: FILE_ATTACHMENT_LIMIT + 2 }, (_, i) => write(directory, `file${i}.txt`, `${i}`));
    await store.importFiles(many, id);
    expect(store.draft(id).files.length).toBe(FILE_ATTACHMENT_LIMIT);
    expect(store.s.error).toBe(`You can attach up to ${FILE_ATTACHMENT_LIMIT} files per message, plus four images.`);

    const removed = store.draft(id).files[0];
    store.removeDraftFile(id, removed.id);
    expect(store.draft(id).files.some((f) => f.id === removed.id)).toBe(false);
    await store.shutdown();
  });

  it("passes text by path once the message's included text is full", async () => {
    const { store, directory, id } = await fixture();
    const paths = Array.from({ length: 5 }, (_, i) => write(directory, `part${i}.txt`, String(i).repeat(FILE_TEXT_LIMIT)));
    await store.importFiles(paths, id);
    // Four files fill the 1 MB budget exactly; the fifth goes by path.
    expect(store.draft(id).files.map((f) => f.text !== undefined)).toEqual([true, true, true, true, false]);
    await store.shutdown();
  });
});
