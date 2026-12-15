import { afterEach, describe, expect, it } from "vitest";
import { chatTurns, turnUser } from "@octo/core";
import type { AgentBackgroundTask } from "@octo/agents";
import { makeStore, QueueHarness, removeRoot, settle, temporaryRoot } from "./fixtures";

const roots: string[] = [];
afterEach(() => { while (roots.length) removeRoot(roots.pop()!); });

class BackgroundHarness extends QueueHarness {
  stopped: string[] = [];
  async stopBackgroundTask(id: string) { this.stopped.push(id); }
  async backgroundOutput(id: string) { return { text: `output of ${id}`, truncated: false, source: "fixture" }; }
}

const task = (state: AgentBackgroundTask["state"]): AgentBackgroundTask => ({ id: "b1", kind: "shell", title: "npm run dev", state, canStop: state === "running", hasOutput: true });

async function fixture() {
  const root = temporaryRoot(); roots.push(root);
  const harness = new BackgroundHarness();
  const { store } = await makeStore(root, { harness });
  return { store, harness };
}

describe("Background work", () => {
  it("publishes the CLI's set, delegates output and stop, and keeps a thread with running work", async () => {
    const { store, harness } = await fixture();
    const id = store.thread!.id, projectID = store.project!.id;
    await store.send(id, "Start the server"); await settle();
    harness.onEvent?.({ type: "backgroundTasks", tasks: [task("running")] });
    harness.onEvent?.({ type: "finished" }); await settle();
    expect(store.s.backgroundTasks[id]).toEqual([task("running")]);
    expect(await store.backgroundOutput(id, "b1")).toMatchObject({ text: "output of b1" });
    await store.stopBackgroundTask(id, "b1");
    expect(harness.stopped).toEqual(["b1"]);

    store.deleteThread(id, projectID);
    expect(store.findThread(id)).toBeDefined();
    expect(store.s.error).toMatch(/background tasks/);
    harness.onEvent?.({ type: "backgroundTasks", tasks: [task("stopped")], unavailable: "Not listed" });
    expect(store.s.backgroundNotices[id]).toBe("Not listed");
    harness.onEvent?.({ type: "backgroundTasks", tasks: [] });
    expect(store.s.backgroundTasks[id]).toBeUndefined();
    expect(store.s.backgroundNotices[id]).toBeUndefined();
    store.deleteThread(id, projectID);
    expect(store.findThread(id)).toBeUndefined();
    await store.shutdown();
  });

  it("shows the CLI's own turn as a notice, and queued sends wait for it", async () => {
    const { store, harness } = await fixture();
    const id = store.thread!.id;
    await store.send(id, "Start the server"); await settle();
    harness.onEvent?.({ type: "finished" }); await settle();
    harness.onEvent?.({ type: "continuation", text: "Background command \"Dev server\" completed" });
    expect(store.isRunning(id)).toBe(true);
    // A duplicate while running starts nothing new.
    harness.onEvent?.({ type: "continuation", text: "Again" });
    await store.send(id, "Next");
    expect(harness.sent).toEqual(["Start the server"]);
    harness.onEvent?.({ type: "textDelta", text: "The server finished." });
    harness.onEvent?.({ type: "finished" }); await settle();
    const turns = chatTurns(store.thread!.messages);
    expect(turns.length).toBe(3);
    const notice = turnUser(turns[1])!;
    expect(notice).toMatchObject({ text: "Background command \"Dev server\" completed", isBackgroundNotice: true });
    expect(notice.work?.outcome).toBe("completed");
    expect(turns[1].messages.at(-1)?.text).toBe("The server finished.");
    expect(harness.sent).toEqual(["Start the server", "Next"]);
    await store.shutdown();
  });
});
