import { afterEach, describe, expect, it } from "vitest";
import type { TurnPlan, WorkStep } from "@octo/core";
import { CodexHarness, type AgentApproval, type AgentEvent } from "../src";
import { ClaudePlanTracker, claudeEditFiles, claudeSettledStep, claudeToolStep } from "../src/claudeSteps";
import { codexCommandStep, codexFileChangeStep, codexPlan } from "../src/codexSteps";
import { dedent, executable, removeRoot, temporaryRoot, untilEnd, within } from "./helpers";

const roots: string[] = [];
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

describe("Codex steps", () => {
  it("reads a command by its parsed actions", () => {
    const read = codexCommandStep("s", { command: "sed -n 1,40p src/a.ts", status: "completed", exitCode: 0, aggregatedOutput: "file body",
      commandActions: [{ type: "read", command: "sed", name: "a.ts", path: "/repo/src/a.ts" }] }, true, "/repo");
    expect(read).toEqual({ id: "s", kind: "read", title: "src/a.ts", state: "completed", exitCode: 0 });

    const search = codexCommandStep("s", { command: "rg -n x src", status: "inProgress",
      commandActions: [{ type: "search", command: "rg", query: "x", path: "src" }] }, false, "/repo");
    expect(search).toMatchObject({ kind: "search", title: "x", detail: "in src", state: "running" });

    const failed = codexCommandStep("s", { command: "npm test", status: "completed", exitCode: 1, durationMs: 300, aggregatedOutput: "boom",
      commandActions: [{ type: "unknown", command: "npm test" }] }, true, "/repo");
    expect(failed).toMatchObject({ kind: "command", title: "npm test", state: "failed", exitCode: 1, durationMs: 300, output: "boom" });

    expect(codexCommandStep("s", { command: "rm -rf x", status: "declined" }, true, "/repo")).toMatchObject({ state: "failed", detail: "declined" });
  });

  it("counts file changes from their diffs, including added and moved files", () => {
    const step = codexFileChangeStep("s", { status: "completed", changes: [
      { path: "/repo/a.ts", kind: { type: "update" }, diff: "@@ -1 +1,2 @@\n-a\n+b\n+c\n" },
      { path: "/repo/new.ts", kind: { type: "add" }, diff: "one\ntwo\n" },
      { path: "/repo/old.ts", kind: { type: "update", move_path: "/repo/moved.ts" }, diff: "" },
    ] }, true, "/repo");
    expect(step.files).toEqual([
      { path: "a.ts", change: "modified", additions: 2, deletions: 1 },
      { path: "new.ts", change: "added", additions: 2, deletions: 0 },
      { path: "moved.ts", previousPath: "old.ts", change: "renamed", additions: 0, deletions: 0 },
    ]);
  });

  it("decodes plans and drops malformed steps", () => {
    const plan = codexPlan({ explanation: "Why", plan: [{ step: "Find", status: "completed" }, { step: "Fix", status: "inProgress" }, { step: 3, status: "pending" }, { step: "Odd", status: "later" }] });
    expect(plan?.steps).toEqual([{ text: "Find", status: "completed" }, { text: "Fix", status: "inProgress" }]);
    expect(plan?.explanation).toBe("Why");
    expect(codexPlan({})).toBeUndefined();
  });

  it("emits steps, the plan and a file approval listing its files", async () => {
    const root = temporaryRoot(); roots.push(root);
    const script = executable(root, "codex-steps", dedent(`
      #!/usr/bin/python3
      import sys, json
      if '--version' in sys.argv:
          print('codex-cli 0.177.3'); sys.exit(0)
      def emit(value): print(json.dumps(value), flush=True)
      ids = dict(threadId='t', turnId='turn')
      for line in sys.stdin:
          obj = json.loads(line)
          method = obj.get('method')
          if method == 'initialize': emit({'id': obj['id'], 'result': {}})
          elif method == 'thread/start': emit({'id': obj['id'], 'result': {'thread': {'id': 't'}}})
          elif method == 'turn/start':
              emit({'id': obj['id'], 'result': {'turn': {'id': 'turn'}}})
              emit({'method': 'turn/started', 'params': dict(threadId='t', turn={'id': 'turn'})})
              emit({'method': 'turn/plan/updated', 'params': dict(ids, plan=[{'step': 'Edit', 'status': 'inProgress'}])})
              cmd = {'id': 'c1', 'type': 'commandExecution', 'command': 'npm test', 'cwd': '${root}', 'status': 'inProgress', 'commandActions': [{'type': 'unknown', 'command': 'npm test'}]}
              emit({'method': 'item/started', 'params': dict(ids, item=cmd)})
              emit({'method': 'item/completed', 'params': dict(ids, item=dict(cmd, status='completed', exitCode=0, durationMs=12, aggregatedOutput='ok'))})
              change = {'id': 'f1', 'type': 'fileChange', 'status': 'inProgress', 'changes': [{'path': '${root}/src/a.ts', 'kind': {'type': 'update'}, 'diff': '-a\\n+b\\n'}]}
              emit({'method': 'item/started', 'params': dict(ids, item=change)})
              emit({'id': 500, 'method': 'item/fileChange/requestApproval', 'params': dict(ids, itemId='f1', reason='Apply the fix')})
          elif obj.get('id') == 500:
              assert obj['result']['decision'] == 'decline'
              emit({'method': 'item/completed', 'params': dict(ids, item={'id': 'f1', 'type': 'fileChange', 'status': 'declined', 'changes': []})})
              emit({'method': 'turn/completed', 'params': {'turn': {'id': 'turn', 'status': 'completed'}}})
    `));
    const harness = new CodexHarness(script);
    try {
      const steps: WorkStep[] = [], plans: TurnPlan[] = [];
      let approval: AgentApproval | undefined;
      const end = untilEnd(harness, (event: AgentEvent) => {
        if (event.type === "step") steps.push(event.step);
        if (event.type === "plan") plans.push(event.plan);
        if (event.type === "activity") throw new Error(`Unexpected activity: ${event.text}`);
        if (event.type === "approval") { approval = event.approval; event.approval.respond(false); }
      });
      await harness.send("go", undefined, root, { permissionMode: "ask" });
      expect(await within(end, 10000)).toEqual({ type: "finished" });
      expect(plans.map((p) => p.steps)).toEqual([[{ text: "Edit", status: "inProgress" }]]);
      expect(steps.map((s) => [s.kind, s.state])).toEqual([["command", "running"], ["command", "completed"], ["edit", "running"], ["edit", "failed"]]);
      expect(steps[1]).toMatchObject({ exitCode: 0, durationMs: 12, output: "ok" });
      expect(approval).toMatchObject({ kind: "fileChange", reason: "Apply the fix", files: [{ path: "src/a.ts", change: "modified", additions: 1, deletions: 1 }] });
      // Each step keeps one identity across its updates, scoped to the connection and turn.
      expect(new Set(steps.map((s) => s.id)).size).toBe(2);
    } finally { harness.shutdown(); }
  });
});

describe("Claude steps", () => {
  it("maps built-in tools to steps with paths relative to the folder", () => {
    expect(claudeToolStep("s", "Bash", { command: "npm test", description: "Run tests" }, "/repo")).toEqual({ id: "s", kind: "command", state: "running", title: "npm test", detail: "Run tests" });
    expect(claudeToolStep("s", "Read", { file_path: "/repo/src/a.ts", offset: 10, limit: 5 }, "/repo")).toMatchObject({ kind: "read", title: "src/a.ts", detail: "lines 10–14" });
    expect(claudeToolStep("s", "Grep", { pattern: "foo", path: "/repo/src" }, "/repo")).toMatchObject({ kind: "search", title: "foo", detail: "in src" });
    expect(claudeToolStep("s", "mcp__github__get_issue", {}, "/repo")).toMatchObject({ kind: "tool", title: "get_issue", detail: "github" });
    expect(claudeToolStep("s", "Task", { description: "Explore", subagent_type: "Explore" }, "/repo")).toMatchObject({ kind: "agent", title: "Explore" });
  });

  it("counts edits and learns when Write created a file", () => {
    expect(claudeEditFiles("MultiEdit", { file_path: "/repo/a.ts", edits: [{ old_string: "a", new_string: "b\nc" }, { old_string: "x\ny", new_string: "" }] }, "/repo"))
      .toEqual([{ path: "a.ts", change: "modified", additions: 2, deletions: 3 }]);
    const write = claudeToolStep("s", "Write", { file_path: "/repo/n.ts", content: "1\n2\n" }, "/repo");
    const settled = claudeSettledStep(write, { content: "File created", is_error: false }, { type: "create", content: "1\n2\n" });
    expect(settled).toMatchObject({ state: "completed", files: [{ path: "n.ts", change: "added", additions: 2, deletions: 0 }] });
  });

  it("settles commands with their exit code and bounded output", () => {
    const bash = claudeToolStep("s", "Bash", { command: "false" }, "/repo");
    expect(claudeSettledStep(bash, { content: "Exit code 1\nnope", is_error: true }, undefined)).toMatchObject({ state: "failed", exitCode: 1, output: "Exit code 1\nnope" });
    expect(claudeSettledStep(bash, { content: [{ type: "text", text: "ok" }] }, undefined)).toMatchObject({ state: "completed", exitCode: 0, output: "ok" });
  });

  it("tracks TodoWrite lists and TaskCreate/TaskUpdate tasks", () => {
    const tracker = new ClaudePlanTracker();
    expect(tracker.use("1", "TodoWrite", { todos: [{ content: "A", status: "completed" }, { content: "B", status: "in_progress" }] })?.steps)
      .toEqual([{ text: "A", status: "completed" }, { text: "B", status: "inProgress" }]);
    const tasks = new ClaudePlanTracker();
    tasks.use("c1", "TaskCreate", { subject: "Write tests", description: "…" });
    tasks.result("c1", "Task #7 created successfully: Write tests");
    expect(tasks.use("u1", "TaskUpdate", { taskId: "7", status: "in_progress" })?.steps).toEqual([{ text: "Write tests", status: "inProgress" }]);
    expect(tasks.use("u2", "TaskUpdate", { taskId: "99", status: "completed" })).toBeUndefined();
    expect(tasks.use("u3", "TaskUpdate", { taskId: "7", status: "deleted" })?.steps).toEqual([]);
  });
});
