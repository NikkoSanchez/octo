import { unifiedDiffCounts, type ChangedFile, type PlanStep, type TurnPlan, type WorkStep } from "@octo/core";
import type { JSONObject } from "./jsonLine";
import { AgentToolDetails } from "./toolDetails";
import { relativePath } from "./stepPaths";

// Codex app-server v2 thread items (`ThreadItem` in `codex app-server generate-json-schema`,
// checked against codex-cli 0.177): commandExecution, fileChange and webSearch become steps;
// `turn/plan/updated` carries the turn's plan.

const isObject = (value: unknown): value is JSONObject => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const int = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined);

/** Output kept on a step: enough to explain a failure, never a whole build log. */
const OUTPUT_LIMIT = 4096;

function state(status: unknown, completed: boolean): WorkStep["state"] {
  switch (status) {
    case "completed": return "completed";
    case "failed": case "declined": return "failed";
    case "inProgress": return completed ? "completed" : "running";
    default: return completed ? "completed" : "running";
  }
}

/**
 * Codex parses each shell command into actions. A command that only reads one file, or only
 * searches, reads as that action; anything else stays a command.
 */
function commandShape(item: JSONObject, directory: string | undefined): Pick<WorkStep, "kind" | "title" | "detail"> {
  const command = str(item.command) ?? "Command";
  const actions = Array.isArray(item.commandActions) ? item.commandActions.filter(isObject) : [];
  if (actions.length > 0 && actions.every((a) => a.type === "read")) {
    const paths = [...new Set(actions.map((a) => relativePath(str(a.path) ?? str(a.name) ?? "", directory)).filter(Boolean))];
    if (paths.length === 1) return { kind: "read", title: paths[0] };
    if (paths.length > 1) return { kind: "read", title: `${paths.length} files`, detail: paths.join(", ") };
  }
  if (actions.length === 1 && (actions[0].type === "search" || actions[0].type === "listFiles")) {
    const action = actions[0];
    const path = str(action.path) ? relativePath(str(action.path)!, directory) : undefined;
    const query = str(action.query);
    if (action.type === "search" && query) return { kind: "search", title: query, detail: path ? `in ${path}` : undefined };
    if (action.type === "listFiles") return { kind: "search", title: path ? `files in ${path}` : "files", detail: undefined };
  }
  return { kind: "command", title: command };
}

export function codexCommandStep(id: string, item: JSONObject, completed: boolean, directory: string | undefined): WorkStep {
  const shape = commandShape(item, directory);
  const exitCode = int(item.exitCode);
  let stepState = state(item.status, completed);
  if (stepState === "completed" && exitCode !== undefined && exitCode !== 0) stepState = "failed";
  const output = str(item.aggregatedOutput);
  return compact({
    id, ...shape, state: stepState, exitCode, durationMs: int(item.durationMs),
    detail: item.status === "declined" ? "declined" : shape.detail,
    // A read's output is the file itself; keep output only where it explains the result.
    output: output && (shape.kind === "command" || stepState === "failed") ? AgentToolDetails.text(tail(output), OUTPUT_LIMIT) : undefined,
  });
}

export function codexFileChanges(item: JSONObject, directory: string | undefined): ChangedFile[] {
  const changes = Array.isArray(item.changes) ? item.changes.filter(isObject) : [];
  return changes.map((change) => {
    const kind = isObject(change.kind) ? str(change.kind.type) : undefined;
    const path = relativePath(str(change.path) ?? "", directory);
    const diff = str(change.diff) ?? "";
    // An added file's diff is its content; a deleted file's is what it held.
    const counts = kind === "add" && !/^[+@]/m.test(diff) ? { additions: lineCount(diff), deletions: 0 }
      : kind === "delete" && !/^[-@]/m.test(diff) ? { additions: 0, deletions: lineCount(diff) }
      : unifiedDiffCounts(diff);
    const movedTo = isObject(change.kind) ? str(change.kind.move_path) : undefined;
    if (kind === "update" && movedTo) {
      return { path: relativePath(movedTo, directory), previousPath: path, change: "renamed" as const, ...counts };
    }
    return { path, change: kind === "add" ? "added" as const : kind === "delete" ? "deleted" as const : "modified" as const, ...counts };
  });
}

export function codexFileChangeStep(id: string, item: JSONObject, completed: boolean, directory: string | undefined): WorkStep {
  const files = codexFileChanges(item, directory);
  return compact({ id, kind: "edit" as const, state: state(item.status, completed), title: files[0]?.path ?? "Files", files,
    detail: item.status === "declined" ? "declined" : undefined });
}

export function codexWebSearchStep(id: string, item: JSONObject, completed: boolean): WorkStep {
  return { id, kind: "web", state: completed ? "completed" : "running", title: AgentToolDetails.text(str(item.query) || "Web search", 512) };
}

const PLAN_STATUS: Record<string, PlanStep["status"]> = { pending: "pending", inProgress: "inProgress", completed: "completed" };

export function codexPlan(params: JSONObject): TurnPlan | undefined {
  if (!Array.isArray(params.plan)) return undefined;
  const steps = params.plan.filter(isObject).flatMap((s) => {
    const text = str(s.step), status = PLAN_STATUS[str(s.status) ?? ""];
    return text && status ? [{ text: AgentToolDetails.text(text, 500), status }] : [];
  });
  const explanation = str(params.explanation);
  return compact({ steps, explanation: explanation ? AgentToolDetails.text(explanation, 2000) : undefined, updatedAt: Date.now() });
}

const lineCount = (text: string) => (text === "" ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length);
const tail = (text: string) => (text.length > OUTPUT_LIMIT * 2 ? text.slice(-OUTPUT_LIMIT * 2) : text);

function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) if (value[key] === undefined) delete value[key];
  return value;
}
