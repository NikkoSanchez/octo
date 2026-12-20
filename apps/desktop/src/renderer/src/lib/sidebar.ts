import {
  chatsProject, hasUnreadCompletion, orderedProjects, orderedThreads, threadActivityAt, threadRecentAt, ThreadPreview, totalLineCounts,
  type ChatMessage, type HarnessID, type LineCounts, type TurnWork, type WorkspaceProject, type WorkspaceThread,
} from "@octo/core";
import type { AppState } from "../../../shared/state";

/** Long thread lists start short and grow by a page at a time. */
export const SIDEBAR_THREAD_INITIAL = 5, SIDEBAR_THREAD_PAGE = 10;
/** Recent lists conversations from every project, newest first, up to this many. */
export const SIDEBAR_RECENT_LIMIT = 40;

/**
 * Why a row asks for a look. Approvals and questions block the agent; a failed or stopped turn is
 * the thread's last outcome while it is idle.
 */
export type SidebarAttention = "approval" | "question" | "failed" | "stopped";

/** The sidebar's view: everything, or one cross-project list. */
export type SidebarFilter = "all" | "needsYou" | "working" | "recent";

/** Everything a sidebar row draws. Plain data, so equal rows compare equal and skip rendering. */
export interface SidebarThread {
  id: string;
  projectID: string;
  projectName: string;
  title: string;
  harness: HarnessID;
  pinned: boolean;
  unread: boolean;
  running: boolean;
  /** Background tasks still running in the thread's CLI process. */
  background: number;
  /** Last activity, for the row's timestamp. */
  activityAt: number;
  /** Messages' last-message line; undefined while working, when typing dots show instead. */
  preview?: string;
  hasMessages: boolean;
  attention?: SidebarAttention;
  /** What is waiting: the command to approve or the question's title. */
  attentionDetail?: string;
  /** Lines the latest turn that changed files added and removed in its checkout. */
  changes?: LineCounts;
  /** For Recent: activity or a newer draft. */
  recentAt: number;
}

export interface SidebarProject {
  id: string;
  name: string;
  root: string;
  pinned: boolean;
  collapsed: boolean;
  unread: number;
  threads: SidebarThread[];
  /** Threads beyond the list's limit. The selected and running threads always stay listed. */
  hidden: number;
  limit: number;
  /** Removing a project waits for its agents, their background tasks and its terminal tabs. */
  busy: boolean;
}

export interface SidebarPresentation {
  chats?: SidebarProject;
  projects: SidebarProject[];
  pinned: SidebarThread[];
  /** Every conversation with messages: waiting ones first, then newest first, up to the limit. */
  recent: SidebarThread[];
  /** Threads waiting on an approval or answer, then unread failures. */
  needsYou: SidebarThread[];
  working: SidebarThread[];
  selectedProject?: string;
  selectedThread?: string;
  projectsCollapsed: boolean;
  projectsUnread: number;
}

// Previews are reduced once per thread object; a settled thread keeps its object between patches.
const previews = new WeakMap<WorkspaceThread, string | undefined>();
function preview(thread: WorkspaceThread): string | undefined {
  if (!previews.has(thread)) previews.set(thread, ThreadPreview.text(thread));
  return previews.get(thread);
}

interface TurnSummary { outcome?: TurnWork["outcome"]; changes?: LineCounts }

// The last turn's outcome and the latest turn's changes, read once per messages array: a settled
// thread keeps its array between patches, so only a streaming thread is scanned again.
const summaries = new WeakMap<ChatMessage[], TurnSummary>();
function turnSummary(messages: ChatMessage[]): TurnSummary {
  let summary = summaries.get(messages);
  if (summary) return summary;
  summary = {};
  let sawWork = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const work = messages[i].role === "user" ? messages[i].work : undefined;
    if (!work) continue;
    if (!sawWork) { summary.outcome = work.outcome; sawWork = true; }
    if (work.changes) { summary.changes = totalLineCounts(work.changes.files); break; }
  }
  summaries.set(messages, summary);
  return summary;
}

const firstLine = (text: string) => text.split("\n", 1)[0].trim().slice(0, 120);

/** What the sidebar knows beyond the archive: who is running and who is waiting. */
interface Live { running: Set<string>; background: Map<string, number>; approvals: Map<string, string>; questions: Map<string, string> }

function attention(thread: WorkspaceThread, live: Live, outcome: TurnWork["outcome"]): SidebarAttention | undefined {
  if (live.approvals.has(thread.id)) return "approval";
  if (live.questions.has(thread.id)) return "question";
  if (live.running.has(thread.id)) return undefined;
  return outcome === "failed" ? "failed" : outcome === "stopped" ? "stopped" : undefined;
}

function row(thread: WorkspaceThread, project: WorkspaceProject, live: Live): SidebarThread {
  const working = live.running.has(thread.id);
  const summary = turnSummary(thread.messages);
  const row: SidebarThread = {
    id: thread.id, projectID: project.id, projectName: project.isChatCollection ? "Chats" : project.name,
    title: thread.title, harness: thread.harness, pinned: thread.isPinned, unread: hasUnreadCompletion(thread), running: working,
    background: live.background.get(thread.id) ?? 0,
    // Streamed text never reaches the sidebar: a working thread shows typing dots.
    activityAt: threadActivityAt(thread), preview: working ? undefined : preview(thread), hasMessages: thread.messages.length > 0,
    recentAt: threadRecentAt(thread),
  };
  const state = attention(thread, live, summary.outcome);
  if (state) row.attention = state;
  const waiting = state === "approval" ? live.approvals.get(thread.id) : state === "question" ? live.questions.get(thread.id) : undefined;
  if (waiting) row.attentionDetail = waiting;
  if (summary.changes && (summary.changes.additions > 0 || summary.changes.deletions > 0)) row.changes = summary.changes;
  return row;
}

/** Waiting on the user: an approval or a question blocks the agent; an unread failure is next. */
export function needsYou(thread: Pick<SidebarThread, "attention" | "unread">): boolean {
  return thread.attention === "approval" || thread.attention === "question" || (thread.attention === "failed" && thread.unread);
}

/** Blocking requests first, then unread failures, then everything else; newest first within each. */
export function priorityOrder(threads: SidebarThread[]): SidebarThread[] {
  const rank = (t: SidebarThread) => (t.attention === "approval" || t.attention === "question" ? 0 : needsYou(t) ? 1 : 2);
  return [...threads].sort((a, b) => rank(a) - rank(b) || b.recentAt - a.recentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Long lists start short and grow by a page at a time. The selected and running threads always stay listed. */
export function threadWindow<T extends { id: string; running: boolean }>(threads: T[], limit: number, keep?: string): { threads: T[]; hidden: number } {
  if (threads.length <= limit) return { threads, hidden: 0 };
  const shown = threads.filter((t, index) => index < limit || t.id === keep || t.running);
  return { threads: shown, hidden: threads.length - shown.length };
}

export function sidebarPresentation(state: AppState, limits: Record<string, number>, terminalShowing: boolean, terminalTabs: Record<string, number>): SidebarPresentation {
  const archive = state.archive;
  const live: Live = {
    running: new Set(state.running),
    background: new Map(Object.entries(state.backgroundTasks ?? {}).map(([id, tasks]) => [id, tasks.filter((t) => t.state === "running").length])),
    approvals: new Map(Object.entries(state.approvals ?? {}).flatMap(([id, list]) => (list[0] ? [[id, firstLine(list[0].command ?? list[0].title)] as const] : []))),
    questions: new Map(Object.entries(state.interactions ?? {}).flatMap(([id, list]) => (list[0] ? [[id, firstLine(list[0].title)] as const] : []))),
  };
  const selected = terminalShowing ? undefined : archive.selectedThreadID;
  // One row per thread, shared by every list it appears in.
  const rows = new Map<string, SidebarThread>();
  const rowFor = (t: WorkspaceThread, p: WorkspaceProject) => {
    let r = rows.get(t.id);
    if (!r) { r = row(t, p, live); rows.set(t.id, r); }
    return r;
  };
  const project = (p: WorkspaceProject): SidebarProject => {
    const limit = limits[p.id] ?? SIDEBAR_THREAD_INITIAL;
    const window = threadWindow(orderedThreads(p).map((t) => rowFor(t, p)), limit, selected);
    return {
      id: p.id, name: p.name, root: p.rootPath, pinned: p.isPinned, collapsed: p.isCollapsed,
      unread: p.threads.filter(hasUnreadCompletion).length, threads: window.threads, hidden: window.hidden, limit,
      busy: p.threads.some((t) => live.running.has(t.id) || (live.background.get(t.id) ?? 0) > 0) || (terminalTabs[p.id] ?? 0) > 0,
    };
  };
  const chats = chatsProject(archive);
  const projects = orderedProjects(archive);
  const every = [...(chats ? [chats] : []), ...projects];
  const all = every.flatMap((p) => p.threads.map((t) => rowFor(t, p)));
  return {
    chats: chats && project(chats),
    projects: projects.map(project),
    // Pinned threads also stay in their project; the strip is a shortcut, as pinned conversations are in Messages.
    pinned: every.flatMap((p) => orderedThreads(p).filter((t) => t.isPinned).map((t) => rowFor(t, p))),
    recent: priorityOrder(all.filter((t) => t.hasMessages)).slice(0, SIDEBAR_RECENT_LIMIT),
    needsYou: priorityOrder(all.filter(needsYou)),
    working: priorityOrder(all.filter((t) => t.running)),
    selectedProject: archive.selectedProjectID,
    selectedThread: archive.selectedThreadID,
    projectsCollapsed: archive.projectsSectionCollapsed === true,
    projectsUnread: projects.reduce((n, p) => n + p.threads.filter(hasUnreadCompletion).length, 0),
  };
}

/** The rows a cross-project filter lists. */
export function filteredThreads(data: SidebarPresentation, filter: Exclude<SidebarFilter, "all">): SidebarThread[] {
  switch (filter) {
    case "needsYou": return data.needsYou;
    case "working": return data.working;
    case "recent": return data.recent;
  }
}

/** The places one conversation can be listed at once; "filtered" is a cross-project filter's list. Only one draws the selection. */
export type SidebarPlace = "pinned" | "home" | "filtered";

/** The place it was opened from while that is listed, otherwise home, the filtered list, then the pinned strip. */
export function selectedPlace(openedFrom: SidebarPlace | undefined, listed: (place: SidebarPlace) => boolean): SidebarPlace | undefined {
  if (openedFrom && listed(openedFrom)) return openedFrom;
  return (["home", "filtered", "pinned"] as const).find(listed);
}

/** Messages' list timestamp: the time today, "Yesterday", the weekday within a week, else the date. */
export function sidebarTimestamp(date: number, now = Date.now()): string {
  const day = new Date(date), today = new Date(now);
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days <= 0) return day.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "Yesterday";
  if (days < 7) return day.toLocaleDateString(undefined, { weekday: "long" });
  return day.toLocaleDateString(undefined, { year: "2-digit", month: "numeric", day: "numeric" });
}

/** A short age for the hover card: now, 5m, 3h, 2d, 1y. */
export function sidebarAge(date: number, now = Date.now()): string {
  const seconds = Math.max(0, (now - date) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  if (seconds < 31_536_000) return `${Math.floor(seconds / 86_400)}d`;
  return `${Math.floor(seconds / 31_536_000)}y`;
}
