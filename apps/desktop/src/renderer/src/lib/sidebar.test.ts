import { expect, it } from "vitest";
import { makeArchive, makeMessage, makeProject, makeThread } from "@octo/core";
import type { AppState } from "../../../shared/state";
import { filteredThreads, needsYou, selectedPlace, sidebarPresentation, sidebarTimestamp, threadWindow } from "./sidebar";
import { deepEqual } from "./equality";
import { insertCommand, slashToken } from "./slashCommands";

it("keeps the selected and running threads listed beyond the page limit", () => {
  const threads = Array.from({ length: 12 }, (_, i) => ({ id: String(i), running: i === 10 }));
  const window = threadWindow(threads, 5, "8");
  expect(window.threads.map((t) => t.id)).toEqual(["0", "1", "2", "3", "4", "8", "10"]);
  expect(window.hidden).toBe(5);
  expect(threadWindow(threads.slice(0, 4), 5).hidden).toBe(0);
});

it("does not change the sidebar presentation for streamed reply text", () => {
  const thread = makeThread({ workingDirectory: "/fixture" });
  thread.messages.push(makeMessage("assistant", "One"));
  const project = makeProject({ name: "Fixture", rootPath: "/fixture", threads: [thread] });
  const state = { archive: makeArchive({ projects: [project] }), running: [thread.id] } as AppState;
  const before = sidebarPresentation(state, {}, false, {});
  thread.messages[0].text = "More streamed output";
  expect(deepEqual(sidebarPresentation(state, {}, false, {}), before)).toBe(true);
  state.running = [];
  expect(deepEqual(sidebarPresentation(state, {}, false, {}), before)).toBe(false);
});

it("draws the selection where the thread was opened while it is listed there, else home, the filtered list, pinned", () => {
  expect(selectedPlace("filtered", () => true)).toBe("filtered");
  expect(selectedPlace("pinned", (place) => place !== "pinned")).toBe("home");
  expect(selectedPlace(undefined, (place) => place === "pinned")).toBe("pinned");
  expect(selectedPlace(undefined, () => false)).toBeUndefined();
});

it("formats row timestamps as Messages does", () => {
  const now = new Date(2026, 9, 25, 15, 0).getTime();
  expect(sidebarTimestamp(new Date(2026, 9, 24, 9, 0).getTime(), now)).toBe("Yesterday");
  expect(sidebarTimestamp(new Date(2026, 9, 21, 9, 0).getTime(), now)).toBe(new Date(2026, 9, 21).toLocaleDateString(undefined, { weekday: "long" }));
  expect(sidebarTimestamp(new Date(2026, 8, 1).getTime(), now)).toBe(new Date(2026, 8, 1).toLocaleDateString(undefined, { year: "2-digit", month: "numeric", day: "numeric" }));
});

it("replaces the complete slash token at UTF-16 caret offsets without sending", () => {
  const text = "🐙 /rev after", token = slashToken(text, 7)!;
  const command = { name: "review", description: "", argumentHint: "" };
  expect(insertCommand(text, token, command)).toEqual({ text: "🐙 /review after", caret: 11 });
  expect(slashToken("https://example.org", 18)).toBeUndefined();
  expect(slashToken("/folder/file", 8)).toBeUndefined();
});

function attentionFixture() {
  const at = (minutes: number) => new Date(2026, 9, 25, 12, minutes).getTime();
  const thread = (title: string, minutes: number, extra: Partial<ReturnType<typeof makeThread>> = {}) => {
    const t = makeThread({ workingDirectory: "/fixture", title });
    t.messages.push(makeMessage("user", title, { createdAt: at(minutes), work: { startedAt: at(minutes), elapsed: 3, outcome: "completed" } }));
    t.messages.push(makeMessage("assistant", "Done", { createdAt: at(minutes), completedAt: at(minutes) }));
    t.lastActivityAt = at(minutes);
    t.createdAt = at(0);
    return Object.assign(t, extra);
  };
  const quiet = thread("Quiet", 50), asking = thread("Asking", 10), approving = thread("Approving", 5);
  const failed = thread("Failed", 30, { unreadCompletedAt: at(31) }), stopped = thread("Stopped", 40), busy = thread("Busy", 20);
  failed.messages[0].work!.outcome = "failed";
  stopped.messages[0].work!.outcome = "stopped";
  // An earlier turn changed files; the latest turn didn't, so its counts still show.
  quiet.messages.unshift(makeMessage("user", "Edit", { createdAt: at(1), work: { startedAt: at(1), outcome: "completed",
    changes: { root: "/fixture", before: "a".repeat(40), after: "b".repeat(40), files: [{ path: "a.ts", change: "modified", additions: 4, deletions: 1 }, { path: "b.ts", change: "added", additions: 2 }] } } }));
  const project = makeProject({ name: "Fixture", rootPath: "/fixture", threads: [quiet, asking, approving, failed, stopped, busy] });
  const state = {
    archive: makeArchive({ projects: [project] }),
    running: [asking.id, approving.id, busy.id],
    approvals: { [approving.id]: [{ id: "x", title: "Run a command", detail: "", command: "pnpm test\n--watch" }] },
    interactions: { [asking.id]: [{ id: "y", title: "Which tagline?", detail: "", fields: [], canDecline: true, cancellationDetail: "" }] },
  } as unknown as AppState;
  return { state, quiet, asking, approving, failed, stopped, busy };
}

it("marks threads waiting on the user and the last turn's outcome", () => {
  const f = attentionFixture();
  const data = sidebarPresentation(f.state, {}, false, {});
  const byID = new Map(data.recent.map((t) => [t.id, t]));
  expect(byID.get(f.approving.id)).toMatchObject({ attention: "approval", attentionDetail: "pnpm test" });
  expect(byID.get(f.asking.id)).toMatchObject({ attention: "question", attentionDetail: "Which tagline?" });
  expect(byID.get(f.failed.id)?.attention).toBe("failed");
  expect(byID.get(f.stopped.id)?.attention).toBe("stopped");
  expect(byID.get(f.busy.id)?.attention).toBeUndefined();
  expect(byID.get(f.quiet.id)?.changes).toEqual({ additions: 6, deletions: 1 });
  expect(needsYou({ attention: "failed", unread: false })).toBe(false);
});

it("lists waiting threads first in Recent and Needs you, then newest first", () => {
  const f = attentionFixture();
  const data = sidebarPresentation(f.state, {}, false, {});
  const titles = (list: { title: string }[]) => list.map((t) => t.title);
  expect(titles(filteredThreads(data, "recent"))).toEqual(["Asking", "Approving", "Failed", "Quiet", "Stopped", "Busy"]);
  expect(titles(filteredThreads(data, "needsYou"))).toEqual(["Asking", "Approving", "Failed"]);
  expect(titles(filteredThreads(data, "working"))).toEqual(["Asking", "Approving", "Busy"]);
});
