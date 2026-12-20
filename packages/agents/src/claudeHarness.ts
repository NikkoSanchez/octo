import { newID, type AgentSettings, type ContextCompaction, type ImageAttachment, type WorkStep } from "@octo/core";
import { CancellationError, findExecutable, ProcessFailure } from "@octo/core/node";
import { ClaudeBackgroundTasks } from "./claudeBackground";
import { ClaudeConnection } from "./claudeConnection";
import { CLAUDE_PLAN_TOOLS, ClaudePlanTracker, claudeEditFiles, claudeSettledStep, claudeShowsStep, claudeToolStep } from "./claudeSteps";
import { decodeClaudeContextUsage, decodeClaudeRateLimit } from "./claudeUsage";
import { decodeClaudeCommands } from "./commands";
import { interactionValidationError, makeField, makeInteraction, type AgentInteraction, type AgentInteractionResponse, type InteractionField } from "./interaction";
import type { JSONObject } from "./jsonLine";
import { AgentToolDetails } from "./toolDetails";
import type { AgentBackgroundOutput, AgentCommand, AgentEvent, AgentHarness, AgentModel, AgentPermissionOption } from "./types";
import { ClaudeTranscriptUsage } from "./usageLedger";

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const isObject = (value: unknown): value is JSONObject => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

interface Question {
  requestID: string;
  input: JSONObject;
  interaction: AgentInteraction;
}

export interface ClaudeHarnessOptions {
  /** How long a connection kept for background work stays open once that work has ended. */
  idleGraceMs?: number;
}

/**
 * Uses the user's CLI, auth and settings. Each turn initializes a fresh `claude -p` connection and
 * resumes explicitly, so settings changes cannot inherit a broader permission mode. The one
 * exception is background work: its processes belong to the CLI, so while any runs the connection
 * outlives its turn, Claude's own follow-up turns arrive as continuations, and only a send with
 * identical settings reuses it.
 */
export class ClaudeHarness implements AgentHarness {
  onEvent?: (event: AgentEvent) => void;
  private readonly executableOverride: string | undefined;
  private connection: ClaudeConnection | undefined;
  /** The settings and folder the current connection was started with. */
  private profile: { args: string; directory: string } | undefined;
  /** True while the connection is kept between turns for background work. */
  private idle = false;
  private idleTimer: NodeJS.Timeout | undefined;
  private readonly idleGraceMs: number;
  private readonly background = new ClaudeBackgroundTasks();
  private publishedTasks = "";
  /** The current turn was started by Claude itself rather than by a send. */
  private continuing = false;
  /** The `uuid` of the user message whose result ends the current turn. */
  private userMessage: string | undefined;
  /** After a stop that kept the CLI alive, the stopped turn's remaining frames are ignored until its result. */
  private discardUntil = 0;
  private generation = newID();
  private active = false;
  private ready = false;
  private confirmedPermissionMode: string | undefined;
  private remoteSession: string | undefined;
  private streamedBlocks = new Set<number>();
  private thinkingBlocks = new Set<number>();
  private completedMessages = new Set<string>();
  private seenRequests = new Set<string>();
  /** Steps by tool_use ID; the tool's name is kept for every call, shown or not. */
  private steps = new Map<string, WorkStep>();
  private toolNames = new Map<string, string>();
  private readonly plans = new ClaudePlanTracker();
  private approvals = new Map<string, { localID: string; input: JSONObject }>();
  private questions = new Map<string, Question>();
  private readonly projectsDirectory: string;
  private compaction: ContextCompaction | undefined;
  private contextQueryActive = false;
  private contextQueryPending = false;
  /** Only the most recently started context query may report, so a slow reply cannot replace a newer one. */
  private contextEpoch = 0;
  /** A finished turn's connection, kept open only for its final context query. */
  private draining: ClaudeConnection | undefined;
  private startup: AbortController | undefined;

  constructor(executable?: string, projectsDirectory = ClaudeTranscriptUsage.projectsDirectory(), options: ClaudeHarnessOptions = {}) {
    this.executableOverride = executable;
    this.projectsDirectory = projectsDirectory;
    this.idleGraceMs = options.idleGraceMs ?? 10_000;
  }

  private emit(event: AgentEvent): void {
    this.onEvent?.(event);
  }

  static readonly permissionOptions: AgentPermissionOption[] = [
    { mode: "ask", title: "Manual", detail: "Claude follows its permission rules and asks before operations that require approval." },
    { mode: "autoReview", title: "Auto", detail: "Claude reviews actions automatically and asks when its permission rules require you. Availability depends on the CLI, model and managed policies." },
  ];

  static arguments(settings: AgentSettings, sessionID: string | undefined): string[] {
    const mode = ClaudeHarness.permissionMode(settings);
    if (settings.reasoningEffort !== undefined && !EFFORTS.includes(settings.reasoningEffort)) throw new ProcessFailure("exited", "Unsupported Claude effort level.");
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
      "--include-partial-messages", "--permission-prompt-tool", "stdio", "--permission-mode", mode];
    if (settings.model !== undefined) args.push("--model", settings.model);
    if (settings.reasoningEffort !== undefined) args.push("--effort", settings.reasoningEffort);
    // Optional-value flags must bind their argument even if a saved value starts with '-'.
    if (sessionID !== undefined) args.push(`--resume=${sessionID}`);
    return args;
  }

  private static permissionMode(settings: AgentSettings): string {
    switch (settings.permissionMode ?? "autoReview") {
      case "ask": return "manual";
      case "autoReview": return "auto";
      default: throw new ProcessFailure("exited", "This Claude adapter supports Manual and Auto. Claude plan mode is not an OS read-only sandbox; full access is not mapped.");
    }
  }

  static validatePermissions(response: JSONObject, settings: AgentSettings): void {
    const requested = ClaudeHarness.permissionMode(settings);
    const actual = str(response.current_permission_mode);
    if (actual === undefined) {
      if (requested === "auto") throw new ProcessFailure("exited", "This Claude CLI did not confirm Auto mode. Update Claude Code or choose Manual before sending.");
      return;
    }
    const expected = requested === "manual" ? "default" : requested;
    if ((actual === "manual" ? "default" : actual) !== expected) {
      throw new ProcessFailure("exited", `Claude did not enable the requested ${requested === "auto" ? "Auto" : "Manual"} mode (reported ${AgentToolDetails.text(actual, 80)}). Check the model and CLI permission settings, or choose Manual before sending.`);
    }
  }

  private static userFrame(sessionID: string | undefined, prompt: string, images: ImageAttachment[], uuid: string): JSONObject {
    const content: JSONObject[] = [];
    if (prompt) content.push({ type: "text", text: prompt });
    for (const image of images) content.push({ type: "image", source: { type: "base64", media_type: "image/png", data: image.pngBase64 } });
    // The CLI lists this uuid in `user_message_uuids` on the result that answers it.
    return { type: "user", uuid, session_id: sessionID ?? "", parent_tool_use_id: null, message: { role: "user", content } };
  }

  /** Per-turn state for a turn on the current connection. */
  private beginTurn(continuing: boolean): void {
    this.generation = newID(); this.active = true; this.continuing = continuing; this.idle = false; this.clearIdleTimer();
    this.streamedBlocks.clear(); this.thinkingBlocks.clear(); this.steps.clear(); this.toolNames.clear();
    this.compaction = undefined; this.contextQueryActive = false; this.contextQueryPending = false;
  }

  async send(prompt: string, sessionID: string | undefined, directory: string, settings: AgentSettings = {}, images: ImageAttachment[] = []): Promise<void> {
    if (this.active) throw new ProcessFailure("exited", "This thread already has a running turn.");
    const args = ClaudeHarness.arguments(settings, sessionID);
    const profile = { args: ClaudeHarness.arguments(settings, undefined).join("\u0000"), directory };
    const kept = this.connection;
    if (kept && this.idle) {
      // Background work keeps the CLI running; a send with the same settings continues that session.
      if (this.profile?.args === profile.args && this.profile.directory === directory && sessionID !== undefined && sessionID === this.remoteSession) {
        const uuid = newID();
        this.beginTurn(false); this.ready = true; this.userMessage = uuid;
        try {
          kept.transport.write(ClaudeHarness.userFrame(sessionID, prompt, images, uuid));
        } catch (error) {
          this.active = false; this.ready = false;
          this.dropConnection();
          throw error;
        }
        return;
      }
      if (this.background.runningCount > 0) {
        throw new ProcessFailure("exited", "Claude is still running background work that was started with this chat's previous model, effort or permissions. Stop it in Background, or switch back to those settings, before sending.");
      }
    }
    const executable = this.executableOverride ?? findExecutable("claude");
    if (!executable) throw new ProcessFailure("missing", "claude");
    const client = new ClaudeConnection(), startup = new AbortController();
    this.dropConnection();
    this.beginTurn(false); this.ready = false; this.connection = client; this.profile = profile; this.remoteSession = sessionID;
    this.confirmedPermissionMode = undefined; this.startup = startup;
    this.completedMessages.clear(); this.seenRequests.clear();
    client.onObject = (object) => { if (this.connection === client) this.receive(object); };
    client.onDisconnect = (detail) => { if (this.connection === client) this.disconnected(detail); };
    try {
      client.start(executable, directory, args);
      const initialized = await client.request({ subtype: "initialize" }, 30_000, startup.signal);
      if (!this.active || this.connection !== client || startup.signal.aborted) throw new CancellationError();
      ClaudeHarness.validatePermissions(initialized, settings);
      this.confirmedPermissionMode = str(initialized.current_permission_mode);
      if (settings.model !== undefined) {
        const model = ClaudeHarness.decodeModels(initialized).find((m) => m.model === settings.model);
        if (!model) throw new ProcessFailure("exited", "The selected Claude model is unavailable. Refresh models and choose again.");
        if (settings.reasoningEffort !== undefined && !model.supportedReasoningEfforts.some((e) => e.reasoningEffort === settings.reasoningEffort)) {
          throw new ProcessFailure("exited", "The selected Claude model does not advertise this effort level.");
        }
      }
      const uuid = newID();
      this.ready = true; this.userMessage = uuid;
      client.transport.write(ClaudeHarness.userFrame(sessionID, prompt, images, uuid));
    } catch (error) {
      client.close();
      if (this.connection === client) { this.active = false; this.ready = false; this.connection = undefined; this.invalidateRequests(); }
      throw error;
    } finally {
      if (this.startup === startup) this.startup = undefined;
    }
  }

  private static async withDiscovery<T>(directory: string, executable: string | undefined, body: (response: JSONObject) => T): Promise<T> {
    const resolved = executable ?? findExecutable("claude");
    if (!resolved) throw new ProcessFailure("missing", "claude");
    const client = new ClaudeConnection();
    try {
      // Catalog discovery must still work when Auto is unavailable, and submits no prompt.
      client.start(resolved, directory, ClaudeHarness.arguments({ permissionMode: "ask" }, undefined));
      return body(await client.request({ subtype: "initialize" }));
    } finally {
      client.close();
    }
  }

  static models(directory: string, executable?: string): Promise<AgentModel[]> {
    return ClaudeHarness.withDiscovery(directory, executable, (r) => ClaudeHarness.decodeModels(r));
  }

  static commands(directory: string, executable?: string): Promise<AgentCommand[]> {
    return ClaudeHarness.withDiscovery(directory, executable, (r) => decodeClaudeCommands(r));
  }

  static decodeModels(response: JSONObject): AgentModel[] {
    const values = response.models;
    if (!Array.isArray(values) || values.length === 0) throw new ProcessFailure("exited", "This Claude CLI did not report a model catalog. CLI defaults remain available.");
    const seen = new Set<string>();
    const models: AgentModel[] = [];
    for (const value of values) {
      if (!isObject(value) || typeof value.value !== "string" || value.value === "" || seen.has(value.value)) continue;
      seen.add(value.value);
      const efforts = value.supportsEffort === true && Array.isArray(value.supportedEffortLevels)
        ? (value.supportedEffortLevels.filter((e) => typeof e === "string" && EFFORTS.includes(e)) as string[]) : [];
      models.push({
        model: value.value, displayName: str(value.displayName) ?? value.value, description: str(value.description) ?? "",
        hidden: false, isDefault: value.value === "default", defaultReasoningEffort: "", inputModalities: ["text", "image"],
        supportedReasoningEfforts: efforts.map((e) => ({ reasoningEffort: e, description: `Claude CLI effort: ${e}` })),
      });
    }
    return models;
  }

  private receive(object: JSONObject): void {
    const type = str(object.type);
    // Background task events arrive during and between turns.
    if (this.background.receive(object)) { this.publishTasks(); this.checkIdle(); return; }
    if (!this.active && !this.between(object)) return;
    if (type === "control_request") { this.controlRequest(object); return; }
    if (type === "control_cancel_request" && typeof object.request_id === "string") { this.resolve(object.request_id); return; }
    if (!this.ready) return;
    // Child-agent text must not replace the owning assistant response.
    if (object.parent_tool_use_id !== undefined && object.parent_tool_use_id !== null) return;
    const session = str(object.session_id);
    if (session) {
      if (this.remoteSession !== undefined && session !== this.remoteSession) return;
      if (this.remoteSession === undefined) { this.remoteSession = session; this.emit({ type: "session", id: session }); }
    }
    switch (type) {
      case "stream_event": this.stream(isObject(object.event) ? object.event : {}); break;
      case "assistant": {
        const message = isObject(object.message) ? object.message : undefined;
        if (!message) return;
        if (typeof message.id === "string") {
          if (this.completedMessages.has(message.id)) return;
          this.completedMessages.add(message.id);
        }
        this.refreshContext();
        const blocks = Array.isArray(message.content) ? message.content : [];
        blocks.forEach((block, index) => {
          if (!isObject(block)) return;
          if (block.type === "text") { if (!this.streamedBlocks.has(index) && typeof block.text === "string") this.emit({ type: "message", text: block.text }); }
          else if (block.type === "thinking") { if (!this.thinkingBlocks.has(index) && typeof block.thinking === "string") this.emit({ type: "reasoningDelta", text: block.thinking }); }
          else if (block.type === "tool_use") this.startTool(block, true);
        });
        this.streamedBlocks.clear(); this.thinkingBlocks.clear();
        break;
      }
      case "user": {
        const message = isObject(object.message) ? object.message : {};
        for (const block of Array.isArray(message.content) ? message.content : []) {
          if (!isObject(block) || block.type !== "tool_result" || typeof block.tool_use_id !== "string") continue;
          if (this.toolNames.get(block.tool_use_id) === "TaskCreate") this.plans.result(block.tool_use_id, block.content);
          const step = this.steps.get(block.tool_use_id);
          if (!step || step.state !== "running") continue;
          // Tool bodies can contain secrets or binary data; the settled step keeps only bounded text.
          const settled = claudeSettledStep(step, block, object.tool_use_result);
          this.steps.set(block.tool_use_id, settled);
          this.emit({ type: "step", step: settled });
        }
        break;
      }
      case "result": {
        if (!this.resultEndsTurn(object)) break;
        if (Array.isArray(object.permission_denials) && object.permission_denials.length > 0) {
          this.emit({ type: "activity", text: `Claude declined ${object.permission_denials.length} operation(s) under its permission policy.` });
        }
        if (object.is_error === true) {
          const errors = Array.isArray(object.errors) && object.errors.every((e) => typeof e === "string") ? (object.errors as string[]).join("\n") : undefined;
          this.end({ type: "failed", text: AgentToolDetails.text(str(object.result) ?? errors ?? "Claude reported an error.") }, "result");
        } else this.end({ type: "finished" }, "result");
        break;
      }
      case "system": {
        if (object.subtype === "init" && typeof object.permissionMode === "string") {
          const mode = object.permissionMode;
          const normalized = mode === "manual" ? "default" : mode;
          const previous = this.confirmedPermissionMode === "manual" ? "default" : this.confirmedPermissionMode;
          if (previous !== undefined && normalized !== previous) {
            this.emit({ type: "interactionUnavailable", text: `Claude changed its permission mode to ${AgentToolDetails.text(mode, 80)}. Its model and managed permission policies remain authoritative.` });
          }
          this.confirmedPermissionMode = normalized;
        }
        if (object.subtype === "status") {
          if (object.status === "compacting") this.compact("compacting");
          else if (this.compaction?.state === "compacting" && typeof object.compact_result === "string") {
            this.compact(object.compact_result === "success" ? "completed" : "interrupted");
          }
        } else if (object.subtype === "compact_boundary") {
          // Completes a reported compaction, or one from a CLI that sent no status (e.g. a manual /compact).
          if (!this.compaction || this.compaction.state === "compacting") this.compact("completed");
          this.emit({ type: "activity", text: "Claude compacted the conversation." });
        }
        break;
      }
      case "rate_limit_event": this.rateLimit(object); break;
    }
  }

  private rateLimit(object: JSONObject): void {
    const usage = decodeClaudeRateLimit(isObject(object.rate_limit_info) ? object.rate_limit_info : {});
    if (usage) this.emit({ type: "usage", usage });
  }

  /**
   * A frame on a connection kept between turns for background work. Main-thread output means
   * Claude started a turn of its own (it reports finished work to the model); that becomes a
   * continuation. Returns true when the frame belongs to that new turn.
   */
  private between(object: JSONObject): boolean {
    const type = str(object.type);
    if (!this.idle) return false;
    if (Date.now() < this.discardUntil) {
      // What remains of a stopped turn, up to its result.
      if (type === "result") this.discardUntil = 0;
      else if (type === "control_request" && typeof object.request_id === "string") {
        try { this.connection?.reject(object.request_id, "The turn was stopped in Octo."); } catch { /* gone */ }
      }
      return false;
    }
    const session = str(object.session_id);
    if (session && this.remoteSession !== undefined && session !== this.remoteSession) return false;
    if (type === "rate_limit_event") { this.rateLimit(object); return false; }
    // A background subagent's own work is not a main-thread turn.
    if (object.parent_tool_use_id !== undefined && object.parent_tool_use_id !== null) return false;
    const starts = type === "stream_event" || type === "assistant" || type === "control_request" || (type === "system" && object.subtype === "init");
    if (!starts) return false;
    this.beginTurn(true); this.ready = true; this.userMessage = undefined;
    this.emit({ type: "continuation", text: this.background.takeNotice() ?? "Claude continued on its own." });
    return true;
  }

  /**
   * Claude answers a send with a result listing its uuid. Its own turns (reporting finished
   * background work) end with results of origin `task-notification`, which can arrive while a
   * send waits behind them.
   */
  private resultEndsTurn(object: JSONObject): boolean {
    if (this.continuing) return true;
    const answered = object.user_message_uuids;
    if (Array.isArray(answered) && answered.length > 0) return this.userMessage !== undefined && answered.includes(this.userMessage);
    return !(isObject(object.origin) && object.origin.kind === "task-notification");
  }

  /** One query in flight per turn; responses that arrive meanwhile schedule a single follow-up. */
  private refreshContext(): void {
    const client = this.connection, session = this.remoteSession;
    if (!client || !session) return;
    if (this.contextQueryActive) { this.contextQueryPending = true; return; }
    this.contextQueryActive = true;
    const owner = this.generation;
    void this.reportContext(client, session).then(() => {
      if (this.generation !== owner) return;
      this.contextQueryActive = false;
      if (this.contextQueryPending) { this.contextQueryPending = false; this.refreshContext(); }
    });
  }

  private async reportContext(client: ClaudeConnection, session: string): Promise<void> {
    const epoch = ++this.contextEpoch;
    let response: JSONObject;
    try { response = await client.request({ subtype: "get_context_usage" }, 10_000); } catch { return; }
    const totals = ClaudeTranscriptUsage.sessionTotals(session, this.projectsDirectory);
    const usage = decodeClaudeContextUsage(response, totals);
    if (epoch !== this.contextEpoch || !usage) return;
    this.emit({ type: "conversationUsage", usage });
  }

  private compact(state: ContextCompaction["state"]): void {
    const current = this.compaction?.state === "compacting" ? this.compaction : undefined;
    if (state === "compacting" && current) return;
    const next: ContextCompaction = current ? { ...current, state } : { id: `${this.generation}:${newID()}`, state, startedAt: Date.now() };
    if (state !== "compacting") next.endedAt = Date.now();
    this.compaction = next;
    this.emit({ type: "compaction", compaction: next });
    if (state === "completed") this.refreshContext();
  }

  private stream(event: JSONObject): void {
    if (event.type === "message_start") { this.streamedBlocks.clear(); this.thinkingBlocks.clear(); }
    if (event.type === "content_block_start" && isObject(event.content_block) && event.content_block.type === "tool_use") this.startTool(event.content_block, false);
    const delta = isObject(event.delta) ? event.delta : undefined;
    if (!delta || typeof event.index !== "number") return;
    if (delta.type === "text_delta" && typeof delta.text === "string") {
      this.streamedBlocks.add(event.index); this.emit({ type: "textDelta", text: delta.text });
    } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
      this.thinkingBlocks.add(event.index); this.emit({ type: "reasoningDelta", text: delta.thinking });
    }
  }

  /**
   * A tool call begins streaming with an empty input; the `assistant` message then repeats it with
   * the complete input, which fills in its step and updates the plan.
   */
  private startTool(block: JSONObject, complete: boolean): void {
    if (typeof block.id !== "string") return;
    const name = AgentToolDetails.text(str(block.name) ?? "Tool", 128);
    const input = isObject(block.input) ? block.input : {};
    this.toolNames.set(block.id, name);
    if (complete && CLAUDE_PLAN_TOOLS.has(name)) {
      const plan = this.plans.use(block.id, name, input);
      if (plan) this.emit({ type: "plan", plan });
    }
    if (!claudeShowsStep(name)) return;
    const previous = this.steps.get(block.id);
    if (previous && (previous.state !== "running" || !complete)) return;
    const step = claudeToolStep(`${this.generation}:${block.id}`, name, input, this.profile?.directory);
    this.steps.set(block.id, step);
    this.emit({ type: "step", step });
  }

  private controlRequest(object: JSONObject): void {
    const id = str(object.request_id);
    const request = isObject(object.request) ? object.request : undefined;
    const client = this.connection;
    if (!id || this.seenRequests.has(id) || !request || !client) return;
    this.seenRequests.add(id);
    const name = str(request.tool_name);
    const input = isObject(request.input) ? request.input : undefined;
    if (!this.ready || request.subtype !== "can_use_tool" || !name || !input) {
      try { client.reject(id, "Octo does not support this Claude control request."); } catch { /* gone */ }
      this.emit({ type: "interactionUnavailable", text: "Unsupported Claude control request declined." });
      return;
    }
    if (name === "AskUserQuestion") {
      const interaction = ClaudeHarness.question(input);
      if (!interaction) {
        try { client.respond(id, { behavior: "deny", message: "Octo supports bounded single-choice questions only." }); } catch { /* gone */ }
        this.emit({ type: "interactionUnavailable", text: "Claude question declined: this question format is unsupported." });
        return;
      }
      this.questions.set(interaction.id, { requestID: id, input, interaction });
      this.emit({ type: "interaction", interaction });
      return;
    }
    const localID = newID(), owner = this.generation;
    this.approvals.set(id, { localID, input });
    const details = [request.description, request.decision_reason, request.blocked_path].filter((v): v is string => typeof v === "string");
    // These values are necessary to review the operation; never dump the full input.
    if (name === "Bash" && typeof input.command === "string") details.push(input.command);
    if (typeof input.file_path === "string") details.push(input.file_path);
    const detail = AgentToolDetails.text(details.length === 0 ? `Claude requests permission to use ${name}. This approval applies to this operation only.` : details.join("\n"));
    const files = claudeEditFiles(name, input, this.profile?.directory);
    const reason = [request.description, request.decision_reason].find((v): v is string => typeof v === "string" && v !== "");
    this.emit({
      type: "approval",
      approval: {
        id: localID, title: AgentToolDetails.text(`${name} approval`, 160), detail,
        kind: name === "Bash" ? "command" : files ? "fileChange" : "tool",
        command: name === "Bash" && typeof input.command === "string" ? AgentToolDetails.text(input.command, 4000) : undefined,
        cwd: name === "Bash" ? this.profile?.directory : undefined,
        reason: reason ? AgentToolDetails.text(reason, 1000) : typeof request.blocked_path === "string" ? `Outside the working folder: ${request.blocked_path}` : undefined,
        files,
        repliesWithDecline: true,
        respond: (allow, reply) => {
          const pending = this.approvals.get(id);
          const current = this.connection;
          if (!this.active || this.generation !== owner || !pending || !current) return;
          const message = reply?.trim() ? `The user declined this operation in Octo and replied: ${reply.trim()}` : "The user declined this operation in Octo.";
          try {
            current.respond(id, allow ? { behavior: "allow", updatedInput: pending.input } : { behavior: "deny", message });
            this.resolve(id);
          } catch (error) { this.end({ type: "failed", text: (error as Error).message }); }
        },
      },
    });
  }

  static question(input: JSONObject): AgentInteraction | undefined {
    const questions = input.questions;
    if (!Array.isArray(questions) || questions.length < 1 || questions.length > 4) return undefined;
    const fields: InteractionField[] = [];
    const seen = new Set<string>();
    for (const question of questions) {
      if (!isObject(question) || (question.multiSelect !== undefined && question.multiSelect !== false)) return undefined;
      const text = question.question, options = question.options;
      if (typeof text !== "string" || text === "" || Array.from(text).length > 2048 || seen.has(text) ||
          !Array.isArray(options) || options.length < 2 || options.length > 8) return undefined;
      seen.add(text);
      const labels = new Set<string>();
      const choices = [];
      for (const option of options) {
        if (!isObject(option) || typeof option.label !== "string" || option.label === "" || Array.from(option.label).length > 256 || labels.has(option.label)) return undefined;
        labels.add(option.label);
        choices.push({ id: option.label, label: option.label, detail: AgentToolDetails.text(str(option.description) ?? "", 1024) });
      }
      fields.push(makeField({ id: text, label: text, kind: "choice", required: true, options: choices, allowsOther: true, minLength: 1 }));
    }
    return makeInteraction({
      title: "Claude has a question", detail: "Choose an answer or enter your own.", fields, canDecline: true,
      cancellationDetail: "Cancel declines this question; it does not approve a tool.",
    });
  }

  respond(id: string, response: AgentInteractionResponse): void {
    const question = this.questions.get(id), client = this.connection;
    if (!this.active || !question || !client) throw new ProcessFailure("exited", "This Claude question is no longer active.");
    let reply: JSONObject;
    if (response.type === "submit") {
      const error = interactionValidationError(question.interaction, response.values);
      if (error) throw new ProcessFailure("exited", error);
      const answers: Record<string, string> = {};
      for (const [key, value] of Object.entries(response.values)) if (value.kind === "text") answers[key] = value.value;
      reply = { behavior: "allow", updatedInput: { ...question.input, answers } };
    } else {
      reply = { behavior: "deny", message: "The user declined this question in Octo." };
    }
    client.respond(question.requestID, reply);
    this.resolve(question.requestID);
  }

  private resolve(requestID: string): void {
    const approval = this.approvals.get(requestID);
    if (approval) { this.approvals.delete(requestID); this.emit({ type: "approvalResolved", id: approval.localID }); }
    for (const [id, question] of [...this.questions]) {
      if (question.requestID === requestID) { this.questions.delete(id); this.emit({ type: "interactionResolved", id }); }
    }
  }

  private invalidateRequests(): void {
    const approvalIDs = [...this.approvals.values()].map((a) => a.localID), questionIDs = [...this.questions.keys()];
    this.approvals.clear(); this.questions.clear();
    for (const id of approvalIDs) this.emit({ type: "approvalResolved", id });
    for (const id of questionIDs) this.emit({ type: "interactionResolved", id });
  }

  /**
   * Ends the current turn. After a result the CLI stays up while background work runs, since
   * ending the process would stop that work; `keep` keeps it for a stop that left it running.
   */
  private end(event: AgentEvent, how: "result" | "close" | "keep" = "close"): void {
    if (!this.active) return;
    this.active = false; this.ready = false; this.continuing = false; this.userMessage = undefined; this.invalidateRequests();
    for (const [id, step] of this.steps) {
      if (step.state !== "running") continue;
      const ended = { ...step, state: "interrupted" as const };
      this.steps.set(id, ended);
      this.emit({ type: "step", step: ended });
    }
    if (this.compaction?.state === "compacting") {
      this.compaction = { ...this.compaction, state: "interrupted", endedAt: Date.now() };
      this.emit({ type: "compaction", compaction: this.compaction });
    }
    const client = this.connection;
    const session = this.remoteSession;
    if (client && (how === "keep" || (how === "result" && this.background.runningCount > 0))) {
      this.idle = true;
      if (how === "result" && session) void this.reportContext(client, session);
    } else {
      this.connection = undefined; this.idle = false;
      if (how === "result" && client && session) {
        // Final accounting arrives after the result, like Codex's late usage notification.
        this.draining?.close();
        this.draining = client;
        void this.reportContext(client, session).then(() => {
          if (event.type === "finished") client.finish(); else client.close();
          if (this.draining === client) this.draining = undefined;
        });
      } else if (event.type === "finished") client?.finish();
      else client?.close();
      if (client) this.background.disconnect();
    }
    this.publishTasks();
    this.emit(event);
    this.checkIdle();
  }

  /** The CLI process exited. Background work ran inside it, so it ended too. */
  private disconnected(detail: string): void {
    if (this.active) { this.end({ type: "failed", text: detail }); return; }
    this.connection = undefined; this.idle = false; this.clearIdleTimer();
    this.background.disconnect();
    this.publishTasks();
  }

  /** Lets a kept connection's CLI exit (or stops it at once when it is broken). */
  private dropConnection(graceful = true): void {
    const client = this.connection;
    this.clearIdleTimer(); this.idle = false;
    if (!client) return;
    this.connection = undefined;
    if (graceful) client.finish(); else client.close();
    this.background.disconnect();
    this.publishTasks();
  }

  /** Once background work is over, the kept connection closes after a short grace for Claude's report turn. */
  private checkIdle(): void {
    const client = this.connection;
    if (this.active || !this.idle || !client) return;
    if (this.background.runningCount > 0) { this.clearIdleTimer(); return; }
    if (this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.connection === client && this.idle && !this.active && this.background.runningCount === 0) this.dropConnection();
    }, this.idleGraceMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }

  private publishTasks(force = false): void {
    const tasks = this.background.list(this.connection !== undefined);
    const key = JSON.stringify(tasks);
    if (!force && key === this.publishedTasks) return;
    this.publishedTasks = key;
    this.emit({ type: "backgroundTasks", tasks });
  }

  refreshBackgroundTasks(): void { this.publishTasks(true); }

  async stopBackgroundTask(id: string): Promise<void> {
    const client = this.connection;
    if (!client || !this.background.isRunning(id)) throw new ProcessFailure("exited", "This background task is no longer running.");
    // Claude reports the outcome as task_updated and task_notification.
    await client.request({ subtype: "stop_task", task_id: id }, 10_000);
  }

  async stopAllBackgroundTasks(): Promise<void> {
    const failures: string[] = [];
    for (const id of this.background.runningIDs()) {
      try { await this.stopBackgroundTask(id); } catch (error) { failures.push((error as Error).message); }
    }
    if (failures.length > 0) throw new ProcessFailure("exited", [...new Set(failures)].join("\n"));
  }

  async backgroundOutput(id: string): Promise<AgentBackgroundOutput> {
    const client = this.connection;
    if (!client) throw new ProcessFailure("exited", "The Claude process that ran this task has exited, so its output is no longer available here.");
    if (!this.background.hasOutput(id)) throw new ProcessFailure("exited", "Claude reports output only for background commands and monitors.");
    const response = await client.request({ subtype: "get_task_output", task_id: id }, 10_000);
    return {
      text: typeof response.output === "string" ? response.output : "",
      totalBytes: typeof response.total_bytes === "number" && Number.isFinite(response.total_bytes) ? response.total_bytes : undefined,
      truncated: response.truncated === true,
      source: "The end of the command's output, as Claude Code's /tasks view shows it (at most 8 KiB).",
    };
  }

  dismissEndedBackgroundTasks(): void {
    this.background.dismissEnded();
    this.publishTasks();
  }

  async steer(): Promise<void> {
    throw new ProcessFailure("exited", "Steering is unavailable in this adapter. Queue a follow-up instead.");
  }

  async interrupt(): Promise<void> {
    this.startup?.abort();
    const client = this.connection;
    if (!this.active || !this.ready || !client || this.background.runningCount === 0) { this.end({ type: "interrupted" }); return; }
    // Like Esc in Claude Code: the turn stops and background work keeps running.
    this.discardUntil = Date.now() + 5_000;
    this.end({ type: "interrupted" }, "keep");
    try {
      await client.request({ subtype: "interrupt" }, 5_000);
    } catch {
      // A turn the CLI did not confirm stopping cannot be left running; ending the process ends it.
      if (this.connection === client && !this.active) this.dropConnection(false);
    }
  }

  shutdown(): void {
    this.startup?.abort();
    this.clearIdleTimer();
    if (this.active) this.end({ type: "interrupted" });
    this.connection?.close(); this.connection = undefined; this.idle = false;
    this.draining?.close(); this.draining = undefined;
    this.background.disconnect();
    this.generation = newID();
  }
}
