import { describe, expect, it } from "vitest";
import {
  byteCountLabel, decodeMessage, decodeTextFile, encodeMessage, fileAttachmentDetail, filePromptContext, isImagePath, makeFileAttachment, makeMessage,
} from "../src";

const bytes = (...values: number[]) => new Uint8Array(values);

describe("File attachments", () => {
  it("decodes UTF-8 text and refuses binary data", () => {
    expect(decodeTextFile(new TextEncoder().encode("hello 🐙\n"))).toBe("hello 🐙\n");
    expect(decodeTextFile(bytes(0xef, 0xbb, 0xbf, 0x61))).toBe("a");
    expect(decodeTextFile(bytes())).toBe("");
    expect(decodeTextFile(bytes(0x61, 0x00, 0x62))).toBeUndefined();
    expect(decodeTextFile(bytes(0xff, 0xfe, 0x61))).toBeUndefined();
    // A truncated multi-byte sequence is not text.
    expect(decodeTextFile(bytes(0x61, 0xf0, 0x9f))).toBeUndefined();
  });

  it("recognizes image paths by extension only", () => {
    expect(isImagePath("/tmp/Shot.PNG")).toBe(true);
    expect(isImagePath("/tmp/photo.heic")).toBe(true);
    expect(isImagePath("/tmp/report.pdf")).toBe(false);
    expect(isImagePath("/tmp/png")).toBe(false);
    expect(isImagePath("/tmp/images.d/notes")).toBe(false);
  });

  it("labels sizes", () => {
    expect(byteCountLabel(0)).toBe("0 B");
    expect(byteCountLabel(1023)).toBe("1023 B");
    expect(byteCountLabel(1024)).toBe("1 KB");
    expect(byteCountLabel(1536)).toBe("1.5 KB");
    expect(byteCountLabel(256 * 1024)).toBe("256 KB");
    expect(byteCountLabel(512 * 1024 * 1024)).toBe("512 MB");
    expect(byteCountLabel(3 * 1024 ** 3)).toBe("3 GB");
  });

  it("puts included text or the path in the prompt, escaping attributes", () => {
    const text = makeFileAttachment({ name: "a \"b\" <c>.md", path: "/x/a \"b\" <c>.md", size: 5, text: "hello" });
    expect(filePromptContext(text)).toBe([
      `<attached_file name="a &quot;b&quot; &lt;c>.md" path="/x/a &quot;b&quot; &lt;c>.md" size="5">`,
      "Contents captured when attached; the file on disk may have changed since.",
      "hello",
      "</attached_file>",
    ].join("\n"));
    expect(fileAttachmentDetail(text)).toBe("5 B · contents included");
    const binary = makeFileAttachment({ name: "report.pdf", path: "/x/report.pdf", size: 2048 });
    expect(filePromptContext(binary)).toBe([
      `<attached_file name="report.pdf" path="/x/report.pdf" size="2048">`,
      "Contents not included. Read the file from this path with your tools if you need it.",
      "</attached_file>",
    ].join("\n"));
    expect(fileAttachmentDetail(binary)).toBe("2 KB · sent by path; the agent reads it from disk");
  });

  it("round-trips through the archive and omits the field when empty", () => {
    const files = [
      makeFileAttachment({ name: "notes.md", path: "/x/notes.md", size: 5, text: "hello" }),
      makeFileAttachment({ name: "report.pdf", path: "/x/report.pdf", size: 2048 }),
    ];
    const message = makeMessage("user", "Read these", { files });
    const encoded = encodeMessage(message);
    expect(encoded.files).toEqual([
      { id: files[0].id, name: "notes.md", path: "/x/notes.md", size: 5, text: "hello" },
      { id: files[1].id, name: "report.pdf", path: "/x/report.pdf", size: 2048 },
    ]);
    expect(decodeMessage(JSON.parse(JSON.stringify(encoded))).files).toEqual(files);
    const plain = encodeMessage(makeMessage("user", "No files"));
    expect("files" in plain).toBe(false);
    // Archives written before file attachments still load.
    expect(decodeMessage(JSON.parse(JSON.stringify(plain))).files).toEqual([]);
  });
});
