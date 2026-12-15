import type { JSONObject } from "./jsonLine";
import { AgentToolDetails } from "./toolDetails";

const isObject = (value: unknown): value is JSONObject => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);

/** One entry of `thread/backgroundTerminals/list` (app-server v2, experimental). */
export interface CodexBackgroundTerminal {
  processId: string;
  itemId: string;
  command: string;
  cwd: string;
  pid?: number;
  cpuPercent?: number;
  memoryKB?: number;
}

export function decodeCodexBackgroundTerminals(page: JSONObject): { terminals: CodexBackgroundTerminal[]; nextCursor?: string } {
  if (!Array.isArray(page.data)) throw new Error("Codex returned a malformed background terminal list.");
  const terminals: CodexBackgroundTerminal[] = [];
  for (const value of page.data) {
    if (!isObject(value) || typeof value.processId !== "string" || value.processId === "" || typeof value.command !== "string") continue;
    terminals.push({
      processId: value.processId,
      itemId: typeof value.itemId === "string" ? value.itemId : "",
      command: value.command,
      cwd: typeof value.cwd === "string" ? value.cwd : "",
      pid: count(value.osPid),
      cpuPercent: count(value.cpuPercent),
      memoryKB: count(value.rssKb),
    });
  }
  return { terminals, nextCursor: typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined };
}

/**
 * Codex runs commands as `<shell> -lc <script>`; the script is what the agent wrote. Anything
 * that is not exactly that shape is shown unchanged.
 */
export function codexCommandText(command: string): string {
  const match = /^(?:\S*\/)?(?:ba|z|da|k)?sh\s+-l?c\s+([\s\S]+)$/.exec(command.trim());
  if (!match) return AgentToolDetails.text(command, 2_000);
  const script = match[1];
  let text = script;
  if (script.length >= 2 && script.startsWith("'") && script.endsWith("'")) {
    text = script.slice(1, -1).replace(/'\\''/g, "'");
  } else if (script.length >= 2 && script.startsWith('"') && script.endsWith('"')) {
    text = script.slice(1, -1).replace(/\\(["\\$`])/g, "$1");
  }
  return AgentToolDetails.text(text, 2_000);
}

/** The newest output Codex has reported for one process: a bounded tail. */
export class OutputTail {
  text = "";
  bytes = 0;
  truncated = false;
  constructor(private readonly limit = 16_384) {}

  append(chunk: string): void {
    if (!chunk) return;
    this.bytes += Buffer.byteLength(chunk);
    this.text += chunk;
    if (this.text.length > this.limit) { this.text = this.text.slice(-this.limit); this.truncated = true; }
  }
}
