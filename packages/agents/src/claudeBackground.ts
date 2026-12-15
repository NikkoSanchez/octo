import type { JSONObject } from "./jsonLine";
import { AgentToolDetails } from "./toolDetails";
import type { AgentBackgroundTask } from "./types";

const isObject = (value: unknown): value is JSONObject => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
/** Ended tasks stay listed (newest first) so their outcome remains visible. */
const ENDED_LIMIT = 20;

interface Entry {
  task: AgentBackgroundTask;
  /** Claude registered it in the background, or later moved it there. Foreground work is the turn itself. */
  backgrounded: boolean;
  /** Housekeeping the CLI asks hosts to keep out of activity indicators. */
  ambient: boolean;
  order: number;
}

/**
 * Claude Code's task events folded into one list: `task_started`, `task_updated`, `task_progress`
 * and `task_notification` edges, plus the `background_tasks_changed` level, which is authoritative
 * for what is still running (a missed edge cannot leave a task shown as running).
 */
export class ClaudeBackgroundTasks {
  private readonly entries = new Map<string, Entry>();
  private live = new Set<string>();
  private order = 0;
  private notices: string[] = [];

  static kind(type: string | undefined): AgentBackgroundTask["kind"] {
    if (type === "local_bash") return "shell";
    if (type === "local_agent") return "agent";
    if (type === "local_workflow") return "workflow";
    return type?.includes("monitor") ? "monitor" : "other";
  }

  /** Handles a task event and returns true; returns false for any other message. */
  receive(object: JSONObject, now = Date.now()): boolean {
    if (object.type !== "system") return false;
    switch (object.subtype) {
      case "background_tasks_changed": {
        if (!Array.isArray(object.tasks)) return true;
        const live = new Set<string>();
        for (const value of object.tasks) {
          if (!isObject(value) || typeof value.task_id !== "string" || value.task_id === "") continue;
          const entry = this.entry(value.task_id, str(value.task_type), str(value.description), now);
          entry.ambient = value.ambient === true;
          entry.backgrounded = true;
          if (entry.ambient) continue;
          live.add(value.task_id);
          if (entry.task.state !== "running") { entry.task.state = "running"; delete entry.task.endedAt; }
        }
        // Leaving the level without an outcome means the work is gone; a later edge may still name the outcome.
        for (const id of this.live) {
          const entry = this.entries.get(id);
          if (!live.has(id) && entry?.task.state === "running") { entry.task.state = "exited"; entry.task.endedAt = now; }
        }
        this.live = live;
        return true;
      }
      case "task_started": {
        const id = str(object.task_id);
        if (!id) return true;
        const entry = this.entry(id, str(object.task_type), str(object.description), now);
        entry.backgrounded = object.is_backgrounded !== false;
        entry.ambient = object.ambient === true || object.skip_transcript === true;
        // A resumed subagent keeps its task ID and starts a new run.
        entry.task.state = "running"; entry.task.startedAt = now; delete entry.task.endedAt;
        const agent = str(object.subagent_type);
        if (agent) entry.task.detail = AgentToolDetails.text(agent, 160);
        return true;
      }
      case "task_updated": {
        const id = str(object.task_id), patch = isObject(object.patch) ? object.patch : undefined;
        const entry = id ? this.entries.get(id) : undefined;
        if (!entry || !patch) return true;
        if (typeof patch.is_backgrounded === "boolean") entry.backgrounded = patch.is_backgrounded;
        if (typeof patch.description === "string" && patch.description) entry.task.title = AgentToolDetails.text(patch.description, 300);
        if (typeof patch.error === "string" && patch.error) entry.task.detail = AgentToolDetails.text(patch.error, 300);
        switch (patch.status) {
          case "pending": case "running": entry.task.state = "running"; delete entry.task.endedAt; break;
          case "completed": entry.task.state = "completed"; break;
          case "failed": entry.task.state = "failed"; break;
          case "killed": entry.task.state = "stopped"; break;
          case "paused": entry.task.state = "stopped"; entry.task.detail = "Paused. Claude can resume it."; break;
        }
        if (entry.task.state !== "running") entry.task.endedAt = typeof patch.end_time === "number" ? patch.end_time : (entry.task.endedAt ?? now);
        return true;
      }
      case "task_progress": {
        const id = str(object.task_id);
        const entry = id ? this.entries.get(id) : undefined;
        const status = str(object.summary) ?? str(object.description);
        if (entry && status) entry.task.detail = AgentToolDetails.text(status, 300);
        return true;
      }
      case "task_notification": {
        const id = str(object.task_id);
        if (!id) return true;
        const entry = this.entry(id, str(object.task_type), undefined, now);
        entry.task.state = object.status === "failed" ? "failed" : object.status === "stopped" ? "stopped" : "completed";
        entry.task.endedAt ??= now;
        const summary = str(object.summary);
        if (summary) entry.task.detail = AgentToolDetails.text(summary, 300);
        this.live.delete(id);
        // Claude reports this outcome to the model in a turn of its own; resumed-process closures start none.
        if (summary && object.reason === undefined && object.skip_transcript !== true && object.ambient !== true && !entry.ambient) {
          this.notices.push(AgentToolDetails.text(summary, 300));
          if (this.notices.length > 3) this.notices.shift();
        }
        return true;
      }
      default:
        return false;
    }
  }

  private entry(id: string, type: string | undefined, description: string | undefined, now: number): Entry {
    let entry = this.entries.get(id);
    if (!entry) {
      const kind = ClaudeBackgroundTasks.kind(type);
      entry = {
        task: { id, kind, title: AgentToolDetails.text(description || (kind === "shell" ? "Background command" : "Background task"), 300), state: "running", startedAt: now, canStop: false, hasOutput: false },
        backgrounded: true, ambient: false, order: this.order++,
      };
      this.entries.set(id, entry);
    } else {
      if (type !== undefined) entry.task.kind = ClaudeBackgroundTasks.kind(type);
      if (description) entry.task.title = AgentToolDetails.text(description, 300);
    }
    return entry;
  }

  /** Background work that ending the CLI process would stop. */
  get runningCount(): number { return this.live.size; }

  isRunning(id: string): boolean { return this.live.has(id); }

  /** Shell and Monitor tasks have output that `get_task_output` can read, running or ended. */
  hasOutput(id: string): boolean {
    const kind = this.entries.get(id)?.task.kind;
    return kind === "shell" || kind === "monitor";
  }

  runningIDs(): string[] { return [...this.live]; }

  /** Why Claude started a turn of its own, from the outcomes it was given. */
  takeNotice(): string | undefined {
    const text = this.notices.join("\n");
    this.notices = [];
    return text || undefined;
  }

  /** Running work first, then ended work, newest first within each. */
  list(connected: boolean): AgentBackgroundTask[] {
    const shown = [...this.entries.values()].filter((e) => !e.ambient && (e.backgrounded || this.live.has(e.task.id))).sort((a, b) => b.order - a.order);
    const running = shown.filter((e) => e.task.state === "running");
    const ended = shown.filter((e) => e.task.state !== "running").slice(0, ENDED_LIMIT);
    return [...running, ...ended].map((e) => ({
      ...e.task,
      canStop: connected && e.task.state === "running",
      hasOutput: connected && (e.task.kind === "shell" || e.task.kind === "monitor"),
    }));
  }

  dismissEnded(): void {
    for (const [id, entry] of [...this.entries]) if (entry.task.state !== "running" && !this.live.has(id)) this.entries.delete(id);
  }

  /** The CLI process ended; everything it ran ended with it. */
  disconnect(now = Date.now()): void {
    for (const entry of this.entries.values()) {
      if (entry.task.state === "running") { entry.task.state = "exited"; entry.task.endedAt = now; }
    }
    this.live = new Set();
    this.notices = [];
  }
}
