import { create } from "zustand";
import { DEFERRED_NOTICE, hasStaged, hasWorking, type ChangedFile, type DiffStat } from "@octo/git/model";
import type { ChangedFile as StepFile, CodeAttachment, DiffScope, ReviewSnapshot, WorkspaceThread } from "@octo/core";
import { call } from "../bridge";

export type DiffLayout = "stacked" | "sideBySide";

/** What Changes compares: the working tree with stage controls, or a read-only comparison. */
export type ChangeView = "uncommitted" | "turn" | "branch";

/** A read-only comparison between two trees, or a tree and the working tree. */
export interface Comparison {
  view: "turn" | "branch";
  from: string;
  /** Absent compares with the working tree. */
  to?: string;
  /** What the comparison describes, e.g. "Since main" or the turn's prompt. */
  label: string;
  files: StepFile[];
  snapshots: ReviewSnapshot[];
  loading: boolean;
  error?: string;
}

/** One checkout's Changes: the Git file list, every diff, and the file the header follows. */
export interface CheckoutReview {
  projectID: string;
  files: ChangedFile[];
  branch: string;
  /** Every tracked and untracked path, for Files and ⌘P. */
  paths: string[];
  /** Tracked-file line counts against HEAD; undefined before the first read or in an unborn repository. */
  diffStat?: DiffStat;
  stagedStat?: DiffStat;
  workingStat?: DiffStat;
  /** Every change, Staged then Unstaged, for the continuous diff. */
  changeSnapshots: ReviewSnapshot[];
  /** The row chosen in the list. Nothing is chosen by default. */
  selectedPath?: string;
  scope: DiffScope;
  /** The file the diff header shows: the chosen one, or the one scrolled to the top. */
  current?: ReviewSnapshot;
  /** Asks the continuous diff to scroll a file to the top; a list click changes the request. */
  reveal?: { index: number; request: number };
  /** The code selected in the diff, attached by Ask Agent or ⇧⌘A. */
  selection?: CodeAttachment;
  /** The code selected in the Files editor. */
  fileSelection?: CodeAttachment;
  loading: boolean;
  loadingSnapshot: boolean;
  error?: string;
  view: ChangeView;
  comparison?: Comparison;
}

interface ReviewState {
  checkouts: Record<string, CheckoutReview>;
  diffLayout: DiffLayout;
  /** Soft-wraps long lines in diffs and the Files editor instead of scrolling sideways. */
  wrapLines: boolean;
}

export const useReview = create<ReviewState>(() => ({ checkouts: {}, diffLayout: "stacked", wrapLines: false }));

const empty = (projectID: string): CheckoutReview => ({
  projectID, files: [], branch: "", paths: [], changeSnapshots: [], scope: "working", loading: false, loadingSnapshot: false, view: "uncommitted",
});

function update(root: string, change: Partial<CheckoutReview> | ((review: CheckoutReview) => Partial<CheckoutReview>)): void {
  useReview.setState((s) => {
    const current = s.checkouts[root];
    if (!current) return s;
    return { checkouts: { ...s.checkouts, [root]: { ...current, ...(typeof change === "function" ? change(current) : change) } } };
  });
}

export function reviewFor(root: string | undefined): CheckoutReview | undefined {
  return root ? useReview.getState().checkouts[root] : undefined;
}

// Results for a superseded refresh or selection are dropped.
const refreshes = new Map<string, number>();
const selections = new Map<string, number>();
let revealRequests = 0;

/** Reads the checkout's changes and every diff. A chosen row survives while its file and group still have changes. */
export async function refreshReview(projectID: string, root: string): Promise<void> {
  const token = (refreshes.get(root) ?? 0) + 1;
  refreshes.set(root, token);
  const current = (() => refreshes.get(root) === token);
  useReview.setState((s) => {
    const existing = s.checkouts[root];
    const next = existing && existing.projectID === projectID ? existing : empty(projectID);
    return { checkouts: { ...s.checkouts, [root]: { ...next, loading: true } } };
  });
  try {
    const data = await call("review", "refresh", root);
    if (!current()) return;
    const entries = [
      ...data.files.filter(hasStaged).map((file) => ({ file, scope: "staged" as const })),
      ...data.files.filter(hasWorking).map((file) => ({ file, scope: "working" as const })),
    ];
    const snapshots = await call("review", "snapshots", entries, projectID, root);
    if (!current()) return;
    update(root, (review) => {
      const selectedPath = review.selectedPath && snapshots.some((s) => s.path === review.selectedPath && s.scope === review.scope) ? review.selectedPath : undefined;
      const keep = review.current && snapshots.find((s) => s.path === review.current!.path && s.scope === review.current!.scope);
      const sameIDs = snapshots.length === review.changeSnapshots.length && snapshots.every((s, i) => s.id === review.changeSnapshots[i].id);
      return {
        files: data.files, branch: data.branch, paths: data.paths,
        diffStat: data.diffStat, stagedStat: data.stagedStat, workingStat: data.workingStat,
        // Unchanged diffs keep their objects, so Pierre keeps its rendered files.
        changeSnapshots: sameIDs ? review.changeSnapshots : snapshots,
        selectedPath, current: keep ?? snapshots[0],
        selection: sameIDs ? review.selection : undefined,
        loading: false, error: undefined,
      };
    });
  } catch (error) {
    if (current()) update(root, { loading: false, error: String(error instanceof Error ? error.message : error), files: [], changeSnapshots: [], current: undefined });
  }
  // A branch comparison ends at the working tree, so it follows the checkout.
  const comparison = reviewFor(root)?.comparison;
  if (current() && reviewFor(root)?.view === "branch" && comparison?.view === "branch" && !comparison.loading) {
    void loadComparison(root, { ...comparison });
  }
}

const comparisons = new Map<string, number>();

/** A turn's before and after trees, as recorded on its user message. */
export interface TurnRange { before: string; after: string; label: string }

export const turnLabel = (text: string) => Array.from(text.replace(/\s+/g, " ").trim()).slice(0, 80).join("") || "Turn";

/** The latest turn in a thread that recorded changes in this checkout. */
export function latestTurnRange(thread: WorkspaceThread | undefined, root: string): TurnRange | undefined {
  const message = thread?.messages.findLast((m) => m.role === "user" && m.work?.changes?.root === root);
  const changes = message?.work?.changes;
  return changes && { before: changes.before, after: changes.after, label: turnLabel(message.text) };
}

/**
 * Switches Changes between the working tree and a read-only comparison. Last turn compares the
 * given turn, or the latest one recorded; Branch compares the merge base with the main branch to
 * the working tree.
 */
export async function showChangeView(projectID: string, root: string, view: ChangeView, turn?: TurnRange): Promise<void> {
  if (!reviewFor(root)) {
    useReview.setState((s) => ({ checkouts: { ...s.checkouts, [root]: empty(projectID) } }));
  }
  if (view === "uncommitted") { update(root, { view }); return; }
  if (view === "turn") {
    if (!turn) { update(root, { view, comparison: { view, from: "", label: "", files: [], snapshots: [], loading: false, error: "No turn in this conversation has recorded changes yet." } }); return; }
    update(root, { view });
    await loadComparison(root, { view, from: turn.before, to: turn.after, label: turn.label, files: [], snapshots: [], loading: true });
    return;
  }
  update(root, { view, comparison: { view, from: "", label: "", files: [], snapshots: [], loading: true } });
  try {
    const base = await call("review", "branchBase", root);
    if (reviewFor(root)?.view !== "branch") return;
    if (!base) { update(root, { comparison: { view, from: "", label: "", files: [], snapshots: [], loading: false, error: "No main branch to compare with." } }); return; }
    await loadComparison(root, { view, from: base.base, label: `Since ${base.name}`, files: [], snapshots: [], loading: true });
  } catch (error) {
    update(root, { comparison: { view, from: "", label: "", files: [], snapshots: [], loading: false, error: message(error) } });
  }
}

async function loadComparison(root: string, comparison: Comparison): Promise<void> {
  const review = reviewFor(root);
  if (!review) return;
  const token = (comparisons.get(root) ?? 0) + 1;
  comparisons.set(root, token);
  const current = () => comparisons.get(root) === token && reviewFor(root)?.view === comparison.view;
  // A refresh keeps the previous result on screen until the new one arrives.
  update(root, (r) => ({ comparison: r.comparison && r.comparison.from === comparison.from && r.comparison.to === comparison.to ? { ...r.comparison, loading: true } : comparison }));
  try {
    const files = await call("review", "compareFiles", root, comparison.from, comparison.to);
    if (!current()) return;
    const snapshots = await call("review", "compareSnapshots", root, review.projectID, comparison.from, comparison.to, files);
    if (!current()) return;
    update(root, { comparison: { ...comparison, files, snapshots, loading: false, error: undefined } });
  } catch (error) {
    if (current()) update(root, { comparison: { ...comparison, loading: false, error: message(error) } });
  }
}

const message = (error: unknown) => String(error instanceof Error ? error.message : error);

/** Choosing a row scrolls the continuous diff to that file; side by side shows it alone. */
export async function selectChange(root: string, file: ChangedFile, requested: DiffScope): Promise<void> {
  const review = reviewFor(root);
  if (!review) return;
  const scope: DiffScope = requested === "staged" && !hasStaged(file) ? "working" : requested === "working" && !hasWorking(file) && hasStaged(file) ? "staged" : requested;
  const token = (selections.get(root) ?? 0) + 1;
  selections.set(root, token);
  const index = review.changeSnapshots.findIndex((s) => s.path === file.path && s.scope === scope);
  if (index >= 0) {
    update(root, { selectedPath: file.path, scope, selection: undefined, current: review.changeSnapshots[index], reveal: { index, request: ++revealRequests }, loadingSnapshot: false });
    // A file past the continuous diff's line limit is read on its own for side by side.
    if (review.changeSnapshots[index].notice !== DEFERRED_NOTICE) return;
  }
  update(root, { selectedPath: file.path, scope, selection: undefined, loadingSnapshot: true });
  try {
    const snapshot = await call("review", "snapshot", file, review.projectID, root, scope);
    if (selections.get(root) === token) update(root, { current: snapshot, loadingSnapshot: false, error: undefined });
  } catch (error) {
    if (selections.get(root) === token) update(root, { loadingSnapshot: false, error: String(error instanceof Error ? error.message : error) });
  }
}

/** The continuous diff scrolled another file to the top. A chosen row follows it. */
export function showVisibleFile(root: string, index: number): void {
  const review = reviewFor(root);
  const file = review?.changeSnapshots[index];
  if (!review || !file || review.current?.id === file.id) return;
  update(root, review.selectedPath ? { current: file, selectedPath: file.path, scope: file.scope } : { current: file });
}

/** Shows the chosen file's other scope, when it has changes there. */
export async function toggleScope(root: string): Promise<void> {
  const review = reviewFor(root);
  const file = review?.files.find((f) => f.path === review.selectedPath);
  if (!review || !file) return;
  const other: DiffScope = review.scope === "working" ? "staged" : "working";
  if (other === "staged" ? hasStaged(file) : hasWorking(file)) await selectChange(root, file, other);
}

export function setDiffLayout(layout: DiffLayout): void {
  useReview.setState((s) => {
    if (s.diffLayout === layout) return s;
    const checkouts = Object.fromEntries(Object.entries(s.checkouts).map(([root, review]) => [root, { ...review, selection: undefined }]));
    return { diffLayout: layout, checkouts };
  });
}

export function toggleWrapLines(): void {
  useReview.setState((s) => ({ wrapLines: !s.wrapLines }));
}

export function setCodeSelection(root: string, selection: CodeAttachment | undefined, surface: "changes" | "files" = "changes"): void {
  update(root, surface === "files" ? { fileSelection: selection } : { selection });
}
