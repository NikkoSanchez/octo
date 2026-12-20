import { afterEach, describe, expect, it } from "vitest";
import type { AgentApproval } from "@octo/agents";
import type { ChangedFile, WorkStep } from "@octo/core";
import type { AttentionEvent, StoreHooks } from "../appStore";
import { makeStore, QueueHarness, removeRoot, settle, temporaryRoot } from "./fixtures";

const roots: string[] = [];
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

const step = (fields: Partial<WorkStep>): WorkStep => ({ id: "s1", kind: "command", state: "running", title: "npm test", ...fields });
const approval = (fields: Partial<AgentApproval>, answers: [boolean, string | undefined][]): AgentApproval =>
  ({ id: "a1", title: "Command approval", detail: "npm test", kind: "command", command: "npm test", respond: (allow, reply) => answers.push([allow, reply]), ...fields });

async function projectFixture(hooks: Partial<StoreHooks> = {}) {
  const root = temporaryRoot(); roots.push(root);
  const harness = new QueueHarness();
  const { store } = await makeStore(root, { harness, hooks });
  await store.addProject(root, async (path) => path);
  return { store, harness, root, id: store.thread!.id };
}

describe("Turn work", () => {
  it("records steps by ID and never reopens a settled one", async () => {
    const { store, harness, id } = await projectFixture();
    await store.send(id, "Go"); await settle();
    harness.onEvent?.({ type: "step", step: step({}) });
    harness.onEvent?.({ type: "step", step: step({ state: "failed", exitCode: 1 }) });
    harness.onEvent?.({ type: "step", step: step({ state: "running" }) });
    harness.onEvent?.({ type: "step", step: step({ id: "s2", kind: "edit", title: "a.ts", files: [{ path: "a.ts", change: "modified" }] }) });
    harness.onEvent?.({ type: "finished" }); await settle();
    const steps = store.findThread(id)!.messages.filter((m) => m.step);
    expect(steps.map((m) => [m.step!.id, m.step!.state, m.text])).toEqual([
      ["s1", "failed", "Ran npm test · exit 1"],
      // A step still running when the turn ends is marked interrupted.
      ["s2", "interrupted", "Edited a.ts · interrupted"],
    ]);
  });

  it("keeps the latest plan on the turn's user message", async () => {
    const { store, harness, id } = await projectFixture();
    await store.send(id, "Plan it"); await settle();
    harness.onEvent?.({ type: "plan", plan: { steps: [{ text: "A", status: "inProgress" }], updatedAt: 1 } });
    harness.onEvent?.({ type: "plan", plan: { steps: [{ text: "A", status: "completed" }, { text: "B", status: "pending" }], updatedAt: 2 } });
    harness.onEvent?.({ type: "finished" }); await settle();
    expect(store.findThread(id)!.messages[0].work?.plan?.steps).toEqual([{ text: "A", status: "completed" }, { text: "B", status: "pending" }]);
  });

  it("snapshots project turns and records the files they changed", async () => {
    const snapshots = ["a".repeat(40), "b".repeat(40)];
    const files: ChangedFile[] = [{ path: "src/a.ts", change: "modified", additions: 2, deletions: 1 }];
    const compared: string[][] = [];
    const { store, harness, id, root } = await projectFixture({
      snapshotCheckout: async () => snapshots.shift(),
      compareSnapshots: async (r, before, after) => { compared.push([r, before, after]); return files; },
    });
    await store.send(id, "Edit"); await settle();
    harness.onEvent?.({ type: "finished" }); await settle(); await settle();
    expect(compared).toEqual([[root, "a".repeat(40), "b".repeat(40)]]);
    expect(store.findThread(id)!.messages[0].work?.changes).toEqual({ root, before: "a".repeat(40), after: "b".repeat(40), files });
  });

  it("skips unchanged turns and Chats conversations", async () => {
    let calls = 0;
    const { store, harness, id } = await projectFixture({ snapshotCheckout: async () => { calls++; return "c".repeat(40); } });
    await store.send(id, "Look"); await settle();
    harness.onEvent?.({ type: "finished" }); await settle(); await settle();
    expect(store.findThread(id)!.messages[0].work?.changes).toBeUndefined();
    await store.openChats(); await store.newChat();
    const chat = store.thread!.id;
    await store.send(chat, "Hi"); await settle();
    harness.onEvent?.({ type: "finished" }); await settle();
    expect(calls).toBe(2);
  });

  it("declines with a reply: passed with the decline, or steered where the adapter can't", async () => {
    const { store, harness, id } = await projectFixture();
    await store.send(id, "Run"); await settle();
    const answers: [boolean, string | undefined][] = [];
    harness.onEvent?.({ type: "approval", approval: approval({ repliesWithDecline: true }, answers) });
    expect(store.s.approvals[id][0]).toMatchObject({ kind: "command", command: "npm test", repliesWithDecline: true });
    expect(store.s.approvals[id][0]).not.toHaveProperty("respond");
    store.answer("a1", id, false, "  Use vitest instead  ");
    expect(answers).toEqual([[false, "Use vitest instead"]]);
    expect(store.findThread(id)!.messages.at(-1)).toMatchObject({ role: "user", text: "Use vitest instead", isSteering: true });

    harness.onEvent?.({ type: "approval", approval: approval({ id: "a2" }, answers) });
    store.answer("a2", id, false, "Try again");
    // Codex can't carry a reply with its decline, so the reply is steered into the running turn.
    expect(answers.at(-1)).toEqual([false, "Try again"]);
    expect(harness.steered).toEqual(["Try again"]);
    harness.steering?.resolve(); await settle();
    expect(store.findThread(id)!.messages.at(-1)).toMatchObject({ role: "user", text: "Try again", isSteering: true });

    harness.onEvent?.({ type: "approval", approval: approval({ id: "a3" }, answers) });
    store.answer("a3", id, true, "ignored");
    expect(answers.at(-1)).toEqual([true, undefined]);
  });

  it("reports approvals, questions, failures and finished turns for notifications", async () => {
    const attention: AttentionEvent[] = [];
    const { store, harness, id } = await projectFixture({ attention: (event) => attention.push(event) });
    await store.send(id, "Go"); await settle();
    harness.onEvent?.({ type: "approval", approval: approval({}, []) });
    harness.onEvent?.({ type: "message", text: "All done." });
    harness.onEvent?.({ type: "finished" }); await settle();
    expect(attention.map((a) => [a.kind, a.body])).toEqual([["approval", "Wants to run npm test"], ["finished", "All done."]]);
  });

  it("leaves a failed turn unread, as it does a completed one", async () => {
    const { store, harness, id } = await projectFixture();
    await store.send(id, "Go"); await settle();
    harness.onEvent?.({ type: "failed", text: "The model is unavailable." }); await settle();
    const thread = store.archive.projects.flatMap((p) => p.threads).find((t) => t.id === id)!;
    expect(thread.unreadCompletedAt).toBeDefined();
    expect(thread.messages.find((m) => m.role === "user")?.work?.outcome).toBe("failed");
  });
});
