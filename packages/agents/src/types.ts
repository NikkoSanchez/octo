import type { AgentPermissionMode, AgentSettings, ChangedFile, ContextCompaction, ConversationUsage, HarnessID, ImageAttachment, ToolActivity, TurnPlan, WorkStep } from "@octo/core";
import type { AgentInteraction, AgentInteractionResponse } from "./interaction";

/** Each capability describes implemented adapter/UI support, not installed tools or account access. */
export interface HarnessCapabilities {
  toolActivity: boolean;
  steering: boolean;
  textToolResults: boolean;
  structuredToolResults: boolean;
  toolInventory: boolean;
  forms: boolean;
  toolQuestions: boolean;
  appAccess: boolean;
  urlElicitation: boolean;
  /** Lists and stops the background work the CLI reports for a thread. */
  backgroundTasks: boolean;
  /** Reads what a background process wrote, as far as the CLI exposes it. */
  backgroundOutput: boolean;
}

const NO_CAPABILITIES: HarnessCapabilities = {
  toolActivity: false, steering: false, textToolResults: false, structuredToolResults: false,
  toolInventory: false, forms: false, toolQuestions: false, appAccess: false, urlElicitation: false,
  backgroundTasks: false, backgroundOutput: false,
};

export const CLAUDE_CAPABILITIES: HarnessCapabilities = {
  ...NO_CAPABILITIES, toolActivity: true, textToolResults: true, toolQuestions: true, backgroundTasks: true, backgroundOutput: true,
};
export const CODEX_CAPABILITIES: HarnessCapabilities = {
  ...NO_CAPABILITIES, steering: true, toolActivity: true, textToolResults: true, structuredToolResults: true,
  forms: true, toolQuestions: true, appAccess: true, backgroundTasks: true, backgroundOutput: true,
};

/**
 * Work the CLI keeps running beside or after a turn: a background shell, a monitor or a subagent.
 * It belongs to the CLI process, so it is session-only and never persisted.
 */
export interface AgentBackgroundTask {
  /** The provider's own task or process ID, unique within the thread. */
  id: string;
  kind: "shell" | "agent" | "monitor" | "workflow" | "other";
  /** The command for a shell, otherwise the provider's description. */
  title: string;
  /** Working directory, the provider's latest status line or its final summary. */
  detail?: string;
  /** `exited` means the process is gone and the CLI reported no outcome. */
  state: "running" | "completed" | "failed" | "stopped" | "exited";
  startedAt?: number;
  endedAt?: number;
  pid?: number;
  cpuPercent?: number;
  memoryKB?: number;
  canStop: boolean;
  hasOutput: boolean;
}

export interface AgentBackgroundOutput {
  /** Plain text; escape sequences are left as the process wrote them. */
  text: string;
  /** Size of everything the process wrote, when the provider reports it. */
  totalBytes?: number;
  /** True when `text` is only the end of a longer output. */
  truncated: boolean;
  /** What the text covers, in the provider's terms. */
  source: string;
}

export interface AgentPermissionOption {
  mode: AgentPermissionMode;
  title: string;
  detail: string;
}

export interface HarnessDescriptor {
  id: HarnessID;
  executable?: string;
  supportsApprovals: boolean;
  detail: string;
  permissionOptions: AgentPermissionOption[];
  defaultPermissionMode?: AgentPermissionMode;
  supportsModels: boolean;
  supportsImages: boolean;
  supportsUsageLimits: boolean;
  /** False when limits arrive only as stream events (no read-only query exists). */
  supportsUsageRefresh: boolean;
  supportsConversationUsage: boolean;
  supportsCompactionStatus: boolean;
  capabilities: HarnessCapabilities;
}

/**
 * An operation the agent wants approved. `respond` is only valid for the connection and turn that
 * raised it. The structured fields are what the provider reported; `detail` is the plain-text
 * fallback and always present.
 */
export interface AgentApproval {
  id: string;
  title: string;
  detail: string;
  kind?: "command" | "fileChange" | "tool";
  command?: string;
  cwd?: string;
  reason?: string;
  files?: ChangedFile[];
  /**
   * Declining with a reply: true when the adapter hands the reply to the agent as part of the
   * decline itself. Otherwise the store delivers it as a steering message.
   */
  repliesWithDecline?: boolean;
  respond: (allow: boolean, reply?: string) => void;
}

/** What the renderer shows for an approval: everything except the responder. */
export type AgentApprovalSummary = Omit<AgentApproval, "respond">;

export type AgentEvent =
  | { type: "session"; id: string }
  | { type: "textDelta"; text: string }
  | { type: "message"; text: string }
  | { type: "activity"; text: string }
  | { type: "activityDelta"; text: string }
  | { type: "reasoningDelta"; text: string }
  | { type: "usage"; usage: AgentUsage }
  | { type: "conversationUsage"; usage: ConversationUsage }
  | { type: "compaction"; compaction: ContextCompaction }
  | { type: "toolActivity"; tool: ToolActivity }
  /** A step started or changed; steps are matched by ID and settle once they leave `running`. */
  | { type: "step"; step: WorkStep }
  /** The turn's plan, replacing the previous one. */
  | { type: "plan"; plan: TurnPlan }
  | { type: "interaction"; interaction: AgentInteraction }
  | { type: "interactionResolved"; id: string }
  | { type: "interactionUnavailable"; text: string }
  | { type: "approval"; approval: AgentApproval }
  | { type: "approvalResolved"; id: string }
  /** The thread's whole background set, replacing the previous one. `unavailable` explains a CLI that cannot list it. */
  | { type: "backgroundTasks"; tasks: AgentBackgroundTask[]; unavailable?: string }
  /** The CLI started a turn of its own (for example after background work finished); `text` says why. */
  | { type: "continuation"; text: string }
  | { type: "finished" }
  | { type: "interrupted" }
  | { type: "failed"; text: string };

export interface AgentHarness {
  onEvent?: (event: AgentEvent) => void;
  send(prompt: string, sessionID: string | undefined, directory: string, settings?: AgentSettings, images?: ImageAttachment[]): Promise<void>;
  steer(prompt: string, images?: ImageAttachment[]): Promise<void>;
  respond(id: string, response: AgentInteractionResponse): void;
  interrupt(): Promise<void>;
  shutdown(): void;
  /** Asks the CLI for its current background set now; the answer arrives as a `backgroundTasks` event. */
  refreshBackgroundTasks?(): void;
  stopBackgroundTask?(id: string): Promise<void>;
  stopAllBackgroundTasks?(): Promise<void>;
  backgroundOutput?(id: string): Promise<AgentBackgroundOutput>;
  /** Forgets background work that has ended. */
  dismissEndedBackgroundTasks?(): void;
}

/** Live background work, which ending the CLI process would stop. */
export function runningBackgroundTasks(tasks: readonly AgentBackgroundTask[] | undefined): AgentBackgroundTask[] {
  return (tasks ?? []).filter((t) => t.state === "running");
}

/** Account limits, not a token count for this conversation. Never infer missing limits as zero. */
export interface AgentUsage {
  buckets: AgentUsageBucket[];
  fetchedAt: number;
}

export interface AgentUsageBucket {
  id: string;
  title: string;
  windows: AgentUsageWindow[];
}

export interface AgentUsageWindow {
  id: string;
  usedPercent?: number;
  durationMinutes?: number;
  resetsAt?: number;
  /** Provider label when the duration alone is ambiguous (for example per-model weekly limits). */
  name?: string;
  /** The provider reported this window as currently rejecting requests. */
  isLimited?: boolean;
}

export function remainingPercent(window: AgentUsageWindow): number | undefined {
  return window.usedPercent === undefined ? undefined : Math.max(0, Math.min(100, 100 - window.usedPercent));
}

export function windowTitle(window: AgentUsageWindow): string {
  if (window.name !== undefined) return window.name;
  const minutes = window.durationMinutes;
  if (!minutes || minutes <= 0) return window.id.charAt(0).toUpperCase() + window.id.slice(1) + " window";
  if (minutes === 10_080) return "Weekly";
  if (minutes % 1_440 === 0) return `${minutes / 1_440}-day window`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour window`;
  return `${minutes}-minute window`;
}

/** Pushed updates may describe only the window that changed; keep other last-known windows. */
export function mergeUsage(update: AgentUsage, existing: AgentUsage | undefined): AgentUsage {
  const buckets = (existing?.buckets ?? []).map((b) => ({ ...b, windows: [...b.windows] }));
  for (const bucket of update.buckets) {
    const index = buckets.findIndex((b) => b.id === bucket.id);
    if (index === -1) { buckets.push({ ...bucket, windows: [...bucket.windows] }); continue; }
    const windows = [...buckets[index].windows];
    for (const window of bucket.windows) {
      const position = windows.findIndex((w) => w.id === window.id);
      if (position === -1) windows.push(window); else windows[position] = window;
    }
    buckets[index] = { ...bucket, windows };
  }
  return { ...update, buckets: buckets.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

/** Provider-neutral catalog consumed by the composer. Values come from the installed CLI. */
export interface AgentModel {
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  isDefault: boolean;
  defaultReasoningEffort: string;
  inputModalities?: string[];
  supportedReasoningEfforts: ReasoningOption[];
}

export function modelSupportsImages(model: AgentModel): boolean {
  return model.inputModalities?.includes("image") ?? true;
}

export interface ReasoningOption {
  reasoningEffort: string;
  description: string;
}

export function reasoningTitle(effort: string): string {
  return effort === "xhigh" ? "Extra high" : effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** User-invocable entries advertised by the provider, never inferred from skill files. */
export interface AgentCommand {
  name: string;
  description: string;
  argumentHint: string;
  skillPath?: string;
}
