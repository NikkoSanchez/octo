import type { ToolActivityState } from "./toolActivity";

/**
 * One thing an agent did during a turn, described the same way for every provider. Adapters fill
 * what their protocol reports; anything unknown stays absent rather than guessed.
 */
export type WorkStepKind = "command" | "read" | "search" | "edit" | "web" | "agent" | "tool";

export type FileChangeKind = "added" | "modified" | "deleted" | "renamed";

export interface ChangedFile {
  /** Relative to the checkout when the provider reports it that way, otherwise as reported. */
  path: string;
  change: FileChangeKind;
  additions?: number;
  deletions?: number;
  previousPath?: string;
}

export interface WorkStep {
  /** Unique within the thread: connection, turn and the provider's item ID. */
  id: string;
  kind: WorkStepKind;
  state: ToolActivityState;
  /** The command line, path, search pattern, URL or tool name. */
  title: string;
  /** Secondary context: where a search ran, a subagent's task, a tool's server. */
  detail?: string;
  files?: ChangedFile[];
  exitCode?: number;
  durationMs?: number;
  /** Bounded, redacted output or result text. */
  output?: string;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function stepFileCount(step: WorkStep): number {
  return step.kind === "edit" ? Math.max(1, step.files?.length ?? 0) : 1;
}

/** The step's verb, in the tense its state calls for. */
export function workStepVerb(step: WorkStep): string {
  const running = step.state === "running";
  switch (step.kind) {
    case "command": return running ? "Running" : "Ran";
    case "read": return running ? "Reading" : "Read";
    case "search": return running ? "Searching" : "Searched";
    case "web": return running ? "Browsing" : "Browsed";
    case "agent": return running ? "Running subagent" : "Ran subagent";
    case "tool": return running ? "Using" : "Used";
    case "edit": {
      const files = step.files ?? [];
      if (files.length > 0 && files.every((f) => f.change === "added")) return running ? "Creating" : "Created";
      if (files.length > 0 && files.every((f) => f.change === "deleted")) return running ? "Deleting" : "Deleted";
      return running ? "Editing" : "Edited";
    }
  }
}

/** What the step targets, as a short label: one file, or a count of several. */
export function workStepTarget(step: WorkStep): string {
  const files = step.files ?? [];
  if (step.kind === "edit" && files.length > 1) return plural(files.length, "file");
  if (step.kind === "edit" && files.length === 1) return files[0].path;
  return step.title;
}

/** Plain text for search, find and older readers, e.g. "Ran npm test (exit 1)". */
export function workStepText(step: WorkStep): string {
  const parts = [`${workStepVerb(step)} ${workStepTarget(step)}`];
  if (step.detail) parts.push(step.detail);
  if (step.exitCode !== undefined && step.exitCode !== 0) parts.push(`exit ${step.exitCode}`);
  if (step.state === "failed" && step.exitCode === undefined) parts.push("failed");
  if (step.state === "interrupted") parts.push("interrupted");
  return parts.join(" · ");
}

/** The running step's line under "Working for…", e.g. "Editing src/hourly.ts". */
export function workStepProgress(step: WorkStep): string {
  return Array.from(`${workStepVerb(step)} ${workStepTarget(step)}`).slice(0, 120).join("");
}

export interface LineCounts { additions: number; deletions: number }

/** Undefined when no file reports counts; files without counts add nothing. */
export function totalLineCounts(files: readonly ChangedFile[]): LineCounts | undefined {
  if (!files.some((f) => f.additions !== undefined || f.deletions !== undefined)) return undefined;
  return files.reduce((sum, f) => ({ additions: sum.additions + (f.additions ?? 0), deletions: sum.deletions + (f.deletions ?? 0) }), { additions: 0, deletions: 0 });
}

/** Added and removed lines in a unified diff, ignoring file and hunk headers. */
export function unifiedDiffCounts(diff: string): LineCounts {
  let additions = 0, deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

const lines = (text: string): string[] => (text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/));

/**
 * Lines changed by replacing `before` with `after`: the lines left once a common start and end are
 * set aside. A close upper bound for search-and-replace edits, which is how agents report them.
 */
export function replacementCounts(before: string, after: string): LineCounts {
  const a = lines(before), b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return { additions: b.length - start - end, deletions: a.length - start - end };
}

/** Steps are combined per file: several edits to one file show as one entry with summed counts. */
export function mergeChangedFiles(lists: readonly (readonly ChangedFile[])[]): ChangedFile[] {
  const byPath = new Map<string, ChangedFile>();
  for (const list of lists) for (const file of list) {
    const existing = byPath.get(file.path);
    if (!existing) { byPath.set(file.path, { ...file }); continue; }
    const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
    byPath.set(file.path, {
      ...existing,
      change: existing.change === "added" && file.change !== "deleted" ? "added" : file.change,
      additions: sum(existing.additions, file.additions),
      deletions: sum(existing.deletions, file.deletions),
    });
  }
  return [...byPath.values()];
}

export function describeSteps(kind: WorkStepKind, count: number): string {
  switch (kind) {
    case "command": return `ran ${plural(count, "command")}`;
    case "read": return `read ${plural(count, "file")}`;
    case "search": return count === 1 ? "searched once" : `searched ${count} times`;
    case "edit": return `edited ${plural(count, "file")}`;
    case "web": return `browsed ${plural(count, "page")}`;
    case "agent": return `ran ${plural(count, "subagent")}`;
    case "tool": return `used ${plural(count, "tool")}`;
  }
}

// MARK: Plans

export type PlanStepStatus = "pending" | "inProgress" | "completed";

export interface PlanStep {
  text: string;
  status: PlanStepStatus;
}

/** The agent's own task list for a turn, replaced whole on each update. */
export interface TurnPlan {
  steps: PlanStep[];
  explanation?: string;
  updatedAt: number;
}

export function planProgress(plan: TurnPlan): { done: number; total: number; current?: PlanStep } {
  const done = plan.steps.filter((s) => s.status === "completed").length;
  const current = plan.steps.find((s) => s.status === "inProgress") ?? plan.steps.find((s) => s.status === "pending");
  return { done, total: plan.steps.length, current };
}

// MARK: Turn changes

/**
 * What a turn changed in its checkout: Git trees written before and after it, and the files that
 * differ between them. Both trees include untracked files and respect ignore rules, so they also
 * capture edits the user made while the turn ran.
 */
export interface TurnChanges {
  /** The checkout root both trees describe. */
  root: string;
  before: string;
  after: string;
  files: ChangedFile[];
}
