import { expect, test } from "@playwright/test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchApp } from "./fixtures";
const modifier = process.platform === "darwin" ? "Meta" : "Control";
function launchFixture() {
  return launchApp({}, (directory) => writeFileSync(join(directory, "preferences.json"), JSON.stringify({ codexExecutablePath: join(import.meta.dirname, "fixtures/codex-ui.py"), theme: "mocha" }), { mode: 0o600 }));
}
test("chat navigation retains drafts, supports IME and list editing, and searches a transcript", async () => {
  const { app, page, close } = await launchFixture();
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await expect(editor).toBeVisible();
    await editor.fill("- one"); await editor.press("Shift+Enter");
    await expect(editor).toHaveValue("- one\n- ");
    await editor.press("Tab"); await expect(editor).toHaveValue("- one\n  - ");
    await editor.fill("unsubmitted draft"); await page.keyboard.press(`${modifier}+n`);
    await expect(editor).toHaveValue("unsubmitted draft");
    await editor.dispatchEvent("compositionstart");
    await editor.press("Enter");
    await expect(page.getByTestId("transcript")).not.toContainText("unsubmitted draft");
    await editor.dispatchEvent("compositionend");
    await editor.fill("hello fixture"); await editor.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("Fixture response complete.");
    await page.keyboard.press(`${modifier}+n`);
    await expect(editor).toHaveValue(""); await editor.fill("remember this draft");
    // ⌘K searches in the sidebar while it shows; Return opens the highlighted result.
    await page.keyboard.press(`${modifier}+k`);
    await page.getByRole("textbox", { name: "Search all chats", exact: true }).fill("hello fixture");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("hello fixture");
    await page.keyboard.press(`${modifier}+n`);
    await expect(editor).toHaveValue("remember this draft");
    await editor.fill("/");
    await expect(page.getByRole("option", { name: /fixture-review/ })).toBeVisible();
    await editor.press("Enter"); await expect(editor).toHaveValue("/fixture-review ");
    await expect(page.getByTestId("transcript")).not.toContainText("Fixture response complete.");
    await page.keyboard.press(`${modifier}+k`); await page.getByRole("textbox", { name: "Search all chats", exact: true }).fill("hello fixture"); await page.keyboard.press("Enter");
    await page.keyboard.press(`${modifier}+f`); await page.getByRole("textbox", { name: "Find in this thread", exact: true }).fill("response");
    await expect(page.locator("mark")).toContainText("response");
    await page.getByRole("button", { name: "Close search", exact: true }).click();
    await page.screenshot({ path: test.info().outputPath("chat.png") });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(480, 700));
    await expect(editor).toBeVisible();
    await expect(page.getByTestId("sidebar")).not.toBeInViewport();
    await page.keyboard.press(`${modifier}+b`); await expect(page.getByTestId("sidebar")).toBeInViewport();
    await page.getByRole("button", { name: "Close sidebar", exact: true }).click();
    await page.screenshot({ path: test.info().outputPath("compact.png") });
    expect(errors).toEqual([]);
  } finally { await close(); }
});
test("attaches files from the picker and by dropping them, and sends their contents to the agent", async () => {
  const { app, page, close } = await launchFixture();
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  const folder = mkdtempSync(join(tmpdir(), "octo-files-"));
  try {
    const notes = join(folder, "notes.md"), data = join(folder, "data.bin");
    writeFileSync(notes, "fixture notes"); writeFileSync(data, Buffer.from([0, 1, 2]));
    // The native open panel is outside the page; answer it as a user would.
    const choose = (paths: string[]) => app.evaluate(({ dialog }, paths) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: paths })) as unknown as typeof dialog.showOpenDialog;
    }, paths);
    const attach = page.getByRole("button", { name: "Attach files", exact: true });
    await choose([notes, data]); await attach.click();
    await expect(page.getByRole("button", { name: "Remove notes.md", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove data.bin", exact: true })).toBeVisible();
    await expect(page.getByText("3 B · by path", { exact: true })).toBeVisible();
    await choose([notes]); await attach.click();
    await expect(page.getByText("notes.md is already attached.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "OK", exact: true }).click();

    // Dragging files over the chat shows the drop target. An item that isn't a file on disk is explained, not attached.
    const transcript = page.getByTestId("transcript");
    const transfer = await page.evaluateHandle(() => { const t = new DataTransfer(); t.items.add(new File(["x"], "clip.txt", { type: "text/plain" })); return t; });
    await transcript.dispatchEvent("dragenter", { dataTransfer: transfer });
    await expect(page.getByTestId("file-drop-target")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("file-drop.png") });
    await transcript.dispatchEvent("drop", { dataTransfer: transfer });
    await expect(page.getByTestId("file-drop-target")).toBeHidden();
    await expect(page.getByText("Only files on disk can be attached. Save the item as a file first.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "OK", exact: true }).click();

    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.fill("read these"); await editor.press("Enter");
    await expect(transcript).toContainText("Received 2 attached files; included text: True");
    await expect(transcript).toContainText("notes.md");
    await expect(page.getByRole("button", { name: "Remove notes.md", exact: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); rmSync(folder, { recursive: true, force: true }); }
});
test("follow-ups queue, stop pauses delivery, and an explicit action resumes", async () => {
  const { page, close } = await launchFixture();
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.fill("hold"); await editor.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("Waiting for your next action.");
    await editor.fill("follow-up"); await editor.press("Enter");
    await expect(page.getByText("Queued · 1")).toBeVisible();
    await expect(page.getByRole("button", { name: "Steer now", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("Queue paused. Messages are kept here until you send them.")).toBeVisible();
    await page.getByRole("button", { name: "Send queued", exact: true }).click();
    await expect(page.getByTestId("transcript")).toContainText("Fixture response complete.");
    await expect(page.getByText("Queued · 1")).toHaveCount(0);
  } finally { await close(); }
});
test("provider decisions require an explicit reply and are retired on stop", async () => {
  const { page, close } = await launchFixture();
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.fill("question"); await editor.press("Enter");
    await expect(page.getByRole("button", { name: "Submit response", exact: true })).toBeDisabled();
    await expect(page.getByTestId("transcript")).not.toContainText("Fixture decision received.");
    await page.getByRole("radio", { name: "North", exact: true }).check();
    await page.getByRole("button", { name: "Submit response", exact: true }).click();
    await expect(page.getByTestId("transcript")).toContainText("Fixture decision received.");
    await editor.fill("approval"); await editor.press("Enter");
    await expect(page.getByRole("button", { name: "Allow Once", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Codex wants to run a command", exact: true })).toBeVisible();
    await expect(page.getByText("Offline fixture approval", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Reply when declining", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByRole("button", { name: "Allow Once", exact: true })).toHaveCount(0);
    await editor.fill("approval"); await editor.press("Enter");
    await page.getByRole("button", { name: "Allow Once", exact: true }).click();
    await expect(page.getByTestId("transcript").getByText("Fixture decision received.", { exact: true })).toHaveCount(2);
  } finally { await close(); }
});

test("reading earlier output stays put as more output arrives", async () => {
  const { page, close } = await launchFixture();
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    const transcript = page.getByTestId("transcript");
    await editor.fill("long"); await editor.press("Enter");
    await expect(transcript).toContainText("Reading line 299");
    await expect.poll(() => transcript.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(72);
    // Following streamed output never draws the scrollbar; the user's own scrolling does, until it fades.
    await expect(transcript).not.toHaveAttribute("data-scrolling");
    // Only the user's own scrolling changes follow intent; streamed layout never does.
    await transcript.hover(); await page.mouse.wheel(0, -100_000);
    await expect.poll(() => transcript.evaluate((node) => node.scrollTop)).toBe(0);
    await expect(transcript).toHaveAttribute("data-scrolling");
    await expect(transcript).not.toHaveAttribute("data-scrolling");
    await expect(page.getByRole("button", { name: "Working · Scroll to end", exact: true })).toBeVisible();
    await editor.fill("more output"); await editor.press("Enter");
    await page.getByRole("button", { name: "Steer now", exact: true }).click();
    await expect(transcript).toContainText("Additional output while you are reading.");
    expect(await transcript.evaluate((node) => node.scrollTop)).toBeLessThan(20);
    await page.getByRole("button", { name: "Working · Scroll to end", exact: true }).click();
    await expect.poll(() => transcript.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThan(72);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
  } finally { await close(); }
});

test("in long threads the scroll-to-end pill steps between prompts and previews the current one", async () => {
  const { page, close } = await launchFixture();
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    const transcript = page.getByTestId("transcript");
    for (const [index, prompt] of ["first prompt", "second prompt"].entries()) {
      await editor.fill(prompt); await editor.press("Enter");
      await expect(transcript.getByText("Fixture response complete.", { exact: true })).toHaveCount(index + 1);
    }
    await editor.fill("long"); await editor.press("Enter");
    await expect(transcript).toContainText("Reading line 299");
    // Following hides the pill; nothing is pinned over the transcript.
    await expect(page.getByRole("button", { name: "Previous prompt", exact: true })).toHaveCount(0);
    await transcript.hover(); await page.mouse.wheel(0, -100_000);
    await expect.poll(() => transcript.evaluate((node) => node.scrollTop)).toBe(0);
    const count = page.getByRole("button", { name: /^Prompt \d of 3: / });
    await expect(count).toHaveText("1 / 3");
    await expect(page.getByTestId("prompt-preview")).toHaveCount(0);
    await count.hover();
    // The preview shows only the prompt; the count is already on the pill.
    await expect(page.getByTestId("prompt-preview")).toHaveText("first prompt");
    await page.getByRole("button", { name: "Next prompt", exact: true }).click();
    await expect(count).toHaveText("2 / 3");
    await page.getByRole("button", { name: "Working · Scroll to end", exact: true }).click();
    await expect(page.getByRole("button", { name: "Next prompt", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
  } finally { await close(); }
});

test("work between replies collapses into one disclosure and the finished turn says how long it took", async () => {
  const { page, close } = await launchFixture();
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.fill("work"); await editor.press("Enter");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByRole("strong")).toHaveText("correct");
    const disclosure = transcript.getByRole("button", { name: "Thought and ran 2 commands", exact: true });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(transcript).not.toContainText("git diff --stat");
    await disclosure.click();
    await expect(transcript).toContainText("git diff --stat");
    await expect(transcript).toContainText(/Worked for \d+s/);
  } finally { await close(); }
});

test("background terminals are listed with their output and stop through the CLI", async () => {
  const { page, close } = await launchFixture();
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  try {
    const editor = page.getByRole("textbox", { name: "Message", exact: true });
    await editor.fill("server"); await editor.press("Enter");
    await expect(page.getByTestId("transcript")).toContainText("The dev server is running in the background.");
    const toggle = page.getByRole("button", { name: /Background\s*1 running/ });
    await expect(toggle).toBeVisible();
    await expect(page.getByTestId("sidebar").getByTitle("1 background task running").first()).toBeVisible();
    await toggle.click();
    await expect(page.getByText("npm run dev", { exact: true })).toBeVisible();
    await expect(page.getByText(/Running · .*PID 4242 · 0\.4% CPU · 50\.0 MB/)).toBeVisible();
    await page.getByRole("button", { name: "Output", exact: true }).click();
    await expect(page.getByRole("region", { name: "Task output" }).or(page.getByLabel("Task output"))).toContainText("Server listening on :3000");
    await page.screenshot({ path: test.info().outputPath("background.png") });
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByRole("button", { name: /Background\s*Nothing running · 1 ended/ })).toBeVisible();
    await expect(page.getByText(/^Stopped · /)).toBeVisible();
    await page.getByRole("button", { name: "Clear ended", exact: true }).click();
    await expect(page.getByRole("button", { name: /Background/ })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { await close(); }
});
