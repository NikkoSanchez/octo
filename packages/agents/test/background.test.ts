import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ClaudeBackgroundTasks, ClaudeHarness, CodexHarness, codexCommandText, decodeCodexBackgroundTerminals, OutputTail,
  type AgentBackgroundTask, type AgentEvent,
} from "../src";
import { dedent, eventually, executable, fixture, removeRoot, temporaryRoot, untilEnd, within } from "./helpers";

const stream = fixture("claude-stream.py");
const roots: string[] = [];
const root = () => { const r = temporaryRoot(); roots.push(r); return r; };
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

const system = (subtype: string, fields: Record<string, unknown>) => ({ type: "system", subtype, ...fields });

describe("ClaudeBackgroundTasks", () => {
  it("follows the level signal, edges and notices as Claude Code emits them", () => {
    const tasks = new ClaudeBackgroundTasks();
    expect(tasks.receive({ type: "assistant" })).toBe(false);
    tasks.receive(system("background_tasks_changed", { tasks: [{ task_id: "b1", task_type: "local_bash", description: "Sleep" }] }), 1);
    tasks.receive(system("task_started", { task_id: "b1", description: "Sleep", is_backgrounded: true, task_type: "local_bash" }), 1);
    tasks.receive(system("task_started", { task_id: "fg", description: "Foreground", is_backgrounded: false, task_type: "local_agent" }), 1);
    tasks.receive(system("task_started", { task_id: "w", description: "Watcher", task_type: "monitor", ambient: true }), 1);
    tasks.receive(system("task_started", { task_id: "a1", description: "Agent A", is_backgrounded: true, task_type: "local_agent", subagent_type: "general-purpose" }), 2);
    tasks.receive(system("background_tasks_changed", { tasks: [{ task_id: "b1", task_type: "local_bash", description: "Sleep" }, { task_id: "a1", task_type: "local_agent", description: "Agent A" }] }), 2);
    tasks.receive(system("task_progress", { task_id: "a1", description: "Running tests" }), 3);
    expect(tasks.runningCount).toBe(2);
    let list = tasks.list(true);
    expect(list.map((t) => [t.id, t.kind, t.state, t.canStop, t.hasOutput])).toEqual([
      ["a1", "agent", "running", true, false], ["b1", "shell", "running", true, true],
    ]);
    expect(list[0].detail).toBe("Running tests");
    // The level can drop before the outcome arrives; the outcome then replaces "exited".
    tasks.receive(system("background_tasks_changed", { tasks: [{ task_id: "a1", task_type: "local_agent", description: "Agent A" }] }), 4);
    expect(tasks.list(true).find((t) => t.id === "b1")?.state).toBe("exited");
    tasks.receive(system("task_updated", { task_id: "b1", patch: { status: "completed", end_time: 5 } }), 6);
    tasks.receive(system("task_notification", { task_id: "b1", status: "completed", summary: "Background command \"Sleep\" completed (exit code 0)", output_file: "/x" }), 6);
    tasks.receive(system("task_notification", { task_id: "old", status: "stopped", summary: "Closed at resume", reason: "unfinished_at_resume" }), 6);
    list = tasks.list(true);
    expect(list.find((t) => t.id === "b1")).toMatchObject({ state: "completed", endedAt: 5, canStop: false, hasOutput: true });
    expect(tasks.takeNotice()).toBe("Background command \"Sleep\" completed (exit code 0)");
    expect(tasks.takeNotice()).toBeUndefined();
    tasks.disconnect(7);
    expect(tasks.runningCount).toBe(0);
    expect(tasks.list(false).find((t) => t.id === "a1")).toMatchObject({ state: "exited", endedAt: 7, canStop: false, hasOutput: false });
    tasks.dismissEnded();
    expect(tasks.list(false)).toEqual([]);
  });
});

describe("Claude background work", () => {
  function setup(): { directory: string; harness: ClaudeHarness; events: AgentEvent[]; tasks: () => AgentBackgroundTask[] } {
    const directory = root();
    writeFileSync(join(directory, ".claude-fixture-permissions.json"), '{"trace":true}');
    const harness = new ClaudeHarness(stream, directory, { idleGraceMs: 50 });
    const events: AgentEvent[] = [];
    const tasks = () => [...events].reverse().find((e): e is Extract<AgentEvent, { type: "backgroundTasks" }> => e.type === "backgroundTasks")?.tasks ?? [];
    return { directory, harness, events, tasks };
  }
  const processes = (directory: string) => readFileSync(join(directory, ".claude-fixture-trace.jsonl"), "utf8").split("\n").filter((l) => l.includes('"argv"')).length;

  it("keeps the CLI for background work, reuses it, reads output, stops work and reports Claude's own turn", async () => {
    const { directory, harness, events, tasks } = setup();
    try {
      let end = untilEnd(harness, (e) => events.push(e));
      await harness.send("background", undefined, directory, { permissionMode: "ask" });
      expect(await within(end, 5000)).toEqual({ type: "finished" });
      expect(tasks()).toEqual([expect.objectContaining({ id: "bfix", kind: "shell", title: "Dev server", state: "running", canStop: true, hasOutput: true })]);
      expect(await harness.backgroundOutput("bfix")).toMatchObject({ text: "listening on :3000\n", totalBytes: 19, truncated: false });

      // Same settings: the running CLI takes the next message, so its background work survives.
      end = untilEnd(harness, (e) => events.push(e));
      await harness.send("again", "fixture-session", directory, { permissionMode: "ask" });
      expect(await within(end, 5000)).toEqual({ type: "finished" });
      expect(events.some((e) => e.type === "message" && e.text === "Again")).toBe(true);
      expect(processes(directory)).toBe(1);
      // Different settings would need a new process, which would end the background work.
      await expect(harness.send("again", "fixture-session", directory, { permissionMode: "autoReview" })).rejects.toThrow(/background work/);

      end = untilEnd(harness, (e) => events.push(e));
      await harness.stopBackgroundTask("bfix");
      expect(await within(end, 5000)).toEqual({ type: "finished" });
      const continuation = events.find((e) => e.type === "continuation");
      expect(continuation).toEqual({ type: "continuation", text: "Background command \"Dev server\" was stopped" });
      const after = events.slice(events.indexOf(continuation!));
      expect(after.some((e) => e.type === "message" && e.text === "The dev server stopped.")).toBe(true);
      expect(after.some((e) => e.type === "message" && e.text === "Subagent")).toBe(false);
      expect(tasks()[0]).toMatchObject({ id: "bfix", state: "stopped", endedAt: 1790000000000 });
      // With nothing left running, the CLI is let go after the grace period.
      await eventually(() => tasks()[0]?.hasOutput === false, 3000);
      await expect(harness.backgroundOutput("bfix")).rejects.toThrow(/exited/);
      harness.dismissEndedBackgroundTasks();
      expect(tasks()).toEqual([]);
    } finally { harness.shutdown(); }
  });

  it("does not end a send on Claude's own report turn that ran first", async () => {
    const { directory, harness, events } = setup();
    try {
      const end = untilEnd(harness, (e) => events.push(e));
      await harness.send("wake-first", undefined, directory, { permissionMode: "ask" });
      expect(await within(end, 5000)).toEqual({ type: "finished" });
      expect(events.filter((e) => e.type === "message").map((e) => (e as { text: string }).text)).toEqual(["Reported", "Reply"]);
    } finally { harness.shutdown(); }
  });

  it("stops a turn without ending running background work", async () => {
    const { directory, harness, events, tasks } = setup();
    try {
      const end = untilEnd(harness, (e) => events.push(e));
      await harness.send("background-hold", undefined, directory, { permissionMode: "ask" });
      await eventually(() => events.some((e) => e.type === "approval"));
      await harness.interrupt();
      expect(await within(end, 5000)).toEqual({ type: "interrupted" });
      await eventually(() => readFileSync(join(directory, ".claude-fixture-trace.jsonl"), "utf8").includes('"interrupt"'));
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(events.some((e) => e.type === "continuation" || e.type === "textDelta")).toBe(false);
      expect(tasks()[0]).toMatchObject({ id: "bfix", state: "running", canStop: true });
    } finally { harness.shutdown(); }
  });
});

describe("Codex background terminals", () => {
  it("decodes lists and shows the agent's command", () => {
    const page = decodeCodexBackgroundTerminals({
      data: [{ processId: "p1", itemId: "i1", command: "/bin/zsh -lc 'npm run dev'", cwd: "/w", osPid: 42, cpuPercent: 1.5, rssKb: 2048 }, { processId: "" }, "x"],
      nextCursor: "",
    });
    expect(page).toEqual({ terminals: [{ processId: "p1", itemId: "i1", command: "/bin/zsh -lc 'npm run dev'", cwd: "/w", pid: 42, cpuPercent: 1.5, memoryKB: 2048 }], nextCursor: undefined });
    expect(() => decodeCodexBackgroundTerminals({})).toThrow();
    expect(codexCommandText("/bin/zsh -lc 'npm run dev'")).toBe("npm run dev");
    expect(codexCommandText("/bin/bash -lc \"node -e \\\"console.log(1)\\\"\"")).toBe("node -e \"console.log(1)\"");
    expect(codexCommandText("bash -lc 'echo '\\''hi'\\'''")).toBe("echo 'hi'");
    expect(codexCommandText("python3 server.py")).toBe("python3 server.py");
    const tail = new OutputTail(4);
    tail.append("abc"); tail.append("def");
    expect([tail.text, tail.bytes, tail.truncated]).toEqual(["cdef", 6, true]);
  });

  function codex(directory: string, version: string): string {
    return executable(directory, "codex-fixture", dedent(`
      #!/usr/bin/python3
      import sys, json
      if '--version' in sys.argv:
          print('${version}'); sys.exit(0)
      def emit(value): print(json.dumps(value), flush=True)
      alive = False
      for line in sys.stdin:
          obj = json.loads(line)
          method, p = obj.get('method'), obj.get('params', {})
          with open('rpc.jsonl', 'a') as log: log.write(line)
          if method == 'initialize': emit(dict(id=obj['id'], result={}))
          elif method in ('thread/start', 'thread/resume'): emit(dict(id=obj['id'], result=dict(thread=dict(id='fixture'))))
          elif method == 'turn/start':
              emit(dict(id=obj['id'], result=dict(turn=dict(id='t1'))))
              item = dict(type='commandExecution', id='exec-1', command="/bin/zsh -lc 'npm run dev'", cwd=p['cwd'], processId='p1',
                          source='unifiedExecStartup', status='inProgress', commandActions=[])
              emit(dict(method='item/started', params=dict(threadId='fixture', turnId='t1', item=item)))
              emit(dict(method='item/commandExecution/outputDelta', params=dict(threadId='other', turnId='t1', itemId='exec-1', delta='wrong thread')))
              emit(dict(method='item/commandExecution/outputDelta', params=dict(threadId='fixture', turnId='t1', itemId='exec-1', delta='ready\\n')))
              item.update(status='completed', aggregatedOutput='ready\\n')
              emit(dict(method='item/completed', params=dict(threadId='fixture', turnId='t1', item=item)))
              alive = True
              emit(dict(method='turn/completed', params=dict(threadId='fixture', turn=dict(id='t1', status='completed'))))
          elif method == 'thread/backgroundTerminals/list':
              assert p['threadId'] == 'fixture'
              data = [dict(processId='p1', itemId='exec-1', command="/bin/zsh -lc 'npm run dev'", cwd='/w', osPid=4242, cpuPercent=0.5, rssKb=1024)] if alive else []
              emit(dict(id=obj['id'], result=dict(data=data, nextCursor=None)))
          elif method == 'thread/backgroundTerminals/terminate':
              assert p == dict(threadId='fixture', processId='p1')
              alive = False
              emit(dict(id=obj['id'], result=dict(terminated=True)))
          elif method not in ('initialized', None): raise AssertionError(method)
    `));
  }

  it("lists, reads and terminates the thread's terminals through the app-server", async () => {
    const directory = root();
    const harness = new CodexHarness(codex(directory, "codex-cli 0.163.0"));
    const events: AgentEvent[] = [];
    const tasks = () => [...events].reverse().find((e): e is Extract<AgentEvent, { type: "backgroundTasks" }> => e.type === "backgroundTasks")?.tasks ?? [];
    try {
      const end = untilEnd(harness, (e) => events.push(e));
      await harness.send("start the server", undefined, directory);
      expect(await within(end, 5000)).toEqual({ type: "finished" });
      await eventually(() => tasks().length === 1, 3000);
      expect(tasks()[0]).toMatchObject({ id: "p1", kind: "shell", title: "npm run dev", detail: "/w", state: "running", pid: 4242, cpuPercent: 0.5, memoryKB: 1024, canStop: true, hasOutput: true });
      expect(await harness.backgroundOutput("p1")).toMatchObject({ text: "ready\n", truncated: false });
      await harness.stopBackgroundTask("p1");
      expect(tasks()[0]).toMatchObject({ id: "p1", state: "stopped", canStop: false, hasOutput: true });
      expect(readFileSync(join(directory, "rpc.jsonl"), "utf8")).toContain("thread/backgroundTerminals/terminate");
    } finally { harness.shutdown(); }
  });

  it("reports background terminals as unavailable before CLI 0.158", async () => {
    const directory = root();
    const harness = new CodexHarness(codex(directory, "codex-cli 0.151.0"));
    const events: AgentEvent[] = [];
    try {
      const end = untilEnd(harness, (e) => events.push(e));
      await harness.send("start the server", undefined, directory);
      await within(end, 5000);
      await eventually(() => events.some((e) => e.type === "backgroundTasks" && e.unavailable !== undefined), 3000);
      expect(readFileSync(join(directory, "rpc.jsonl"), "utf8")).not.toContain("backgroundTerminals");
    } finally { harness.shutdown(); }
  });
});
