import { describe, expect, it } from "vitest";
import {
  chatTurns, decodeMessage, encodeMessage, groupSummary, makeMessage, mergeChangedFiles, planProgress, replacementCounts, totalLineCounts,
  turnLiveStatus, unifiedDiffCounts, workStepText, type WorkStep,
} from "../src";

const step = (fields: Partial<WorkStep>): WorkStep => ({ id: "s", kind: "command", state: "completed", title: "npm test", ...fields });
const roundTrip = <T>(value: T): T => JSON.parse(JSON.stringify(value));

describe("work steps", () => {
  it("counts unified diff lines without file headers", () => {
    const diff = "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n context\n-old\n+new\n+added\n";
    expect(unifiedDiffCounts(diff)).toEqual({ additions: 2, deletions: 1 });
  });

  it("counts a replacement by the lines between a shared start and end", () => {
    expect(replacementCounts("a\nb\nc\n", "a\nB\nB2\nc\n")).toEqual({ additions: 2, deletions: 1 });
    expect(replacementCounts("", "x\ny")).toEqual({ additions: 2, deletions: 0 });
    expect(replacementCounts("same", "same")).toEqual({ additions: 0, deletions: 0 });
  });

  it("merges edits to one file and sums only known counts", () => {
    const merged = mergeChangedFiles([
      [{ path: "a.ts", change: "added", additions: 3, deletions: 0 }],
      [{ path: "a.ts", change: "modified", additions: 1, deletions: 2 }, { path: "b.ts", change: "modified" }],
    ]);
    expect(merged).toEqual([{ path: "a.ts", change: "added", additions: 4, deletions: 2 }, { path: "b.ts", change: "modified" }]);
    expect(totalLineCounts(merged)).toEqual({ additions: 4, deletions: 2 });
    expect(totalLineCounts([{ path: "b.ts", change: "modified" }])).toBeUndefined();
  });

  it("describes steps in plain text for search and older readers", () => {
    expect(workStepText(step({ exitCode: 1, state: "failed" }))).toBe("Ran npm test · exit 1");
    expect(workStepText(step({ kind: "edit", title: "", files: [{ path: "src/a.ts", change: "added" }] }))).toBe("Created src/a.ts");
    expect(workStepText(step({ kind: "search", title: "°C", detail: "in src", state: "running" }))).toBe("Searching °C · in src");
  });

  it("summarizes a run of steps, counting edited files once", () => {
    const messages = [
      makeMessage("reasoning", "Looking"),
      makeMessage("activity", "", { step: step({ kind: "search", title: "x" }) }),
      makeMessage("activity", "", { step: step({ kind: "read", title: "a.ts" }) }),
      makeMessage("activity", "", { step: step({ kind: "edit", title: "", files: [{ path: "a.ts", change: "modified" }] }) }),
      makeMessage("activity", "", { step: step({ kind: "edit", title: "", files: [{ path: "a.ts", change: "modified" }, { path: "b.ts", change: "added" }] }) }),
      makeMessage("activity", "", { step: step({}) }),
    ];
    expect(groupSummary(messages)).toBe("Thought, searched once, read 1 file, edited 2 files and ran 1 command");
  });

  it("reports the running step as live status", () => {
    const messages = [makeMessage("user", "Go"), makeMessage("activity", "", { step: step({ kind: "edit", state: "running", title: "", files: [{ path: "src/h.ts", change: "modified" }] }) })];
    expect(turnLiveStatus(chatTurns(messages)[0])).toBe("Editing src/h.ts");
  });

  it("reports plan progress and the current step", () => {
    const plan = { updatedAt: 0, steps: [{ text: "Find", status: "completed" as const }, { text: "Fix", status: "inProgress" as const }, { text: "Test", status: "pending" as const }] };
    expect(planProgress(plan)).toEqual({ done: 1, total: 3, current: plan.steps[1] });
  });

  it("round-trips steps, plans and turn changes through the archive", () => {
    const user = makeMessage("user", "Go", {
      work: {
        startedAt: 1_700_000_000_000, elapsed: 3, outcome: "completed",
        plan: { steps: [{ text: "Fix", status: "completed" }], explanation: "Short", updatedAt: 1_700_000_001_000 },
        changes: { root: "/r", before: "a".repeat(40), after: "b".repeat(40), files: [{ path: "x.ts", change: "renamed", previousPath: "y.ts", additions: 1, deletions: 0 }] },
      },
    });
    const activity = makeMessage("activity", "Ran npm test", { step: step({ exitCode: 0, durationMs: 1200, output: "ok", files: undefined }) });
    expect(decodeMessage(roundTrip(encodeMessage(user))).work).toEqual(user.work);
    expect(decodeMessage(roundTrip(encodeMessage(activity))).step).toEqual(activity.step);
    // Older messages carry neither field.
    expect(encodeMessage(makeMessage("activity", "x"))).not.toHaveProperty("step");
  });
});
