import { replacementCounts, type ChangedFile, type PlanStep, type TurnPlan, type WorkStep } from "@octo/core";
import type { JSONObject } from "./jsonLine";
import { relativePath } from "./stepPaths";
import { AgentToolDetails } from "./toolDetails";

// Claude Code's built-in tools as they appear in stream-json `tool_use` blocks (checked against
// Claude Code 2.1.346). Inputs arrive empty when a block starts streaming and complete on the
// `assistant` message; results arrive as `tool_result` blocks with `tool_use_result` beside them.

const isObject = (value: unknown): value is JSONObject => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
const OUTPUT_LIMIT = 4096;

/** Tools that maintain the task list. They update the plan instead of appearing as steps. */
export const CLAUDE_PLAN_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList"]);
/** Tools Octo shows in other ways (a question card) or that carry no work of their own. */
const HIDDEN_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode", "EnterPlanMode"]);

export function claudeShowsStep(name: string): boolean {
  return !CLAUDE_PLAN_TOOLS.has(name) && !HIDDEN_TOOLS.has(name);
}

function edits(input: JSONObject): { additions: number; deletions: number } {
  const list = Array.isArray(input.edits) ? input.edits.filter(isObject) : [input];
  let additions = 0, deletions = 0;
  for (const e of list) {
    const c = replacementCounts(typeof e.old_string === "string" ? e.old_string : "", typeof e.new_string === "string" ? e.new_string : "");
    additions += c.additions; deletions += c.deletions;
  }
  return { additions, deletions };
}

/** The files an edit tool's input would change, for steps and approval cards. */
export function claudeEditFiles(name: string, input: JSONObject, directory: string | undefined): ChangedFile[] | undefined {
  const path = str(input.file_path) ?? str(input.notebook_path);
  if (!path) return undefined;
  const relative = relativePath(path, directory);
  switch (name) {
    case "Edit": case "MultiEdit": return [{ path: relative, change: "modified", ...edits(input) }];
    // Whether Write creates or replaces the file is only known from its result.
    case "Write": return [{ path: relative, change: "modified" }];
    case "NotebookEdit": return [{ path: relative, change: "modified" }];
    default: return undefined;
  }
}

/** A step for a tool call, from whatever of its input is known so far. */
export function claudeToolStep(id: string, name: string, input: JSONObject, directory: string | undefined): WorkStep {
  const running = "running" as const;
  const rel = (path: unknown) => (typeof path === "string" ? relativePath(path, directory) : undefined);
  switch (name) {
    case "Bash":
      return compact({ id, kind: "command", state: running, title: AgentToolDetails.text(str(input.command) ?? "Command", 2000), detail: str(input.description) });
    case "Read": {
      const offset = typeof input.offset === "number" ? input.offset : undefined, limit = typeof input.limit === "number" ? input.limit : undefined;
      const detail = offset !== undefined && limit !== undefined ? `lines ${offset}–${offset + limit - 1}` : undefined;
      return compact({ id, kind: "read", state: running, title: rel(input.file_path) ?? "File", detail });
    }
    case "Edit": case "MultiEdit": case "Write": case "NotebookEdit": {
      const files = claudeEditFiles(name, input, directory);
      return compact({ id, kind: "edit", state: running, title: files?.[0]?.path ?? "File", files });
    }
    case "Grep": {
      const where = rel(input.path) ?? str(input.glob);
      return compact({ id, kind: "search", state: running, title: AgentToolDetails.text(str(input.pattern) ?? "Search", 500), detail: where ? `in ${where}` : undefined });
    }
    case "Glob": {
      const where = rel(input.path);
      return compact({ id, kind: "search", state: running, title: AgentToolDetails.text(str(input.pattern) ?? "Files", 500), detail: where ? `in ${where}` : undefined });
    }
    case "LS": return { id, kind: "search", state: running, title: `files in ${rel(input.path) ?? "."}` };
    case "WebFetch": return { id, kind: "web", state: running, title: AgentToolDetails.text(str(input.url) ?? "Page", 1000) };
    case "WebSearch": return { id, kind: "web", state: running, title: AgentToolDetails.text(str(input.query) ?? "Web search", 500) };
    case "Task": case "Agent":
      return compact({ id, kind: "agent", state: running, title: AgentToolDetails.text(str(input.description) ?? "Subagent", 300), detail: str(input.subagent_type) });
    default: {
      // MCP tools are named mcp__server__tool.
      const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
      return mcp ? { id, kind: "tool", state: running, title: mcp[2], detail: mcp[1] } : { id, kind: "tool", state: running, title: name };
    }
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.slice(0, 16).map((b) => (isObject(b) && b.type === "text" && typeof b.text === "string" ? b.text : "")).filter(Boolean).join("\n");
}

/** The step once its `tool_result` arrives. `toolUseResult` is the CLI's structured result, when present. */
export function claudeSettledStep(step: WorkStep, block: JSONObject, toolUseResult: unknown): WorkStep {
  const failed = block.is_error === true;
  const text = resultText(block.content);
  const settled: WorkStep = { ...step, state: failed ? "failed" : "completed" };
  if (step.kind === "command") {
    const exit = /exit code[:\s]+(-?\d+)/i.exec(text);
    if (exit) settled.exitCode = Number(exit[1]);
    else if (!failed) settled.exitCode = 0;
  }
  if (step.kind === "edit" && isObject(toolUseResult) && toolUseResult.type === "create" && typeof toolUseResult.content === "string" && settled.files?.length === 1) {
    const lines = toolUseResult.content === "" ? 0 : toolUseResult.content.replace(/\r?\n$/, "").split(/\r?\n/).length;
    settled.files = [{ ...settled.files[0], change: "added", additions: lines, deletions: 0 }];
  }
  // A read's result is the file itself and a search's is its matches; keep output where it explains the step.
  const keep = failed || step.kind === "command" || step.kind === "agent" || step.kind === "tool" || step.kind === "web";
  if (keep && text) settled.output = AgentToolDetails.text(text.length > OUTPUT_LIMIT * 2 ? text.slice(-OUTPUT_LIMIT * 2) : text, OUTPUT_LIMIT);
  return settled;
}

const TODO_STATUS: Record<string, PlanStep["status"] | undefined> = { pending: "pending", in_progress: "inProgress", completed: "completed" };

/**
 * Claude's task list. TodoWrite replaces the whole list; TaskCreate adds one task, whose ID is only
 * in its result text ("Task #3 created successfully"), and TaskUpdate changes one by ID.
 */
export class ClaudePlanTracker {
  private tasks: { key: string; id?: string; text: string; status: PlanStep["status"] }[] = [];
  private pendingCreates = new Map<string, number>();

  /** Returns the new plan when this tool call changed it. */
  use(toolUseID: string, name: string, input: JSONObject): TurnPlan | undefined {
    if (name === "TodoWrite" && Array.isArray(input.todos)) {
      this.tasks = input.todos.filter(isObject).flatMap((todo, index) => {
        const text = str(todo.content), status = TODO_STATUS[str(todo.status) ?? ""];
        return text && status ? [{ key: `todo:${index}`, text, status }] : [];
      });
      return this.plan();
    }
    if (name === "TaskCreate") {
      const text = str(input.subject) ?? str(input.description);
      if (!text) return undefined;
      this.pendingCreates.set(toolUseID, this.tasks.length);
      this.tasks.push({ key: toolUseID, text, status: "pending" });
      return this.plan();
    }
    if (name === "TaskUpdate") {
      const id = str(input.taskId) ?? (typeof input.taskId === "number" ? String(input.taskId) : undefined);
      const task = id ? this.tasks.find((t) => t.id === id) : undefined;
      if (!task) return undefined;
      if (input.status === "deleted") this.tasks = this.tasks.filter((t) => t !== task);
      else {
        const status = TODO_STATUS[str(input.status) ?? ""];
        if (status) task.status = status;
        const subject = str(input.subject);
        if (subject) task.text = subject;
      }
      return this.plan();
    }
    return undefined;
  }

  /** TaskCreate's result names the new task's ID. */
  result(toolUseID: string, content: unknown): void {
    const index = this.pendingCreates.get(toolUseID);
    if (index === undefined) return;
    this.pendingCreates.delete(toolUseID);
    const match = /#(\d+)/.exec(resultText(content));
    const task = this.tasks.find((t) => t.key === toolUseID);
    if (match && task) task.id = match[1];
  }

  private plan(): TurnPlan {
    return { steps: this.tasks.map((t) => ({ text: AgentToolDetails.text(t.text, 500), status: t.status })), updatedAt: Date.now() };
  }
}

function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}
