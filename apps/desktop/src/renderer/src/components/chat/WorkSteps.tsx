import { memo } from "react";
import { Bot, ChevronDown, ChevronRight, Circle, CircleCheck, CircleDot, FilePen, FileText, GitCompare, Globe, Search, SquareTerminal, Wrench } from "lucide-react";
import {
  planProgress, totalLineCounts, workStepTarget, workStepVerb,
  type ChangedFile, type ChatTurn, type TurnChanges, type TurnPlan, type WorkStep, type WorkStepKind,
} from "@octo/core";
import { reviewTurn, revealChangedFile } from "../../lib/workspace";
import { ArcSpinner, cx, HoverButton } from "../controls";
import { Highlighted } from "./Markdown";
import styles from "./chat.module.css";

const ICONS: Record<WorkStepKind, typeof FileText> = {
  command: SquareTerminal, read: FileText, search: Search, edit: FilePen, web: Globe, agent: Bot, tool: Wrench,
};

/** Successful reads, searches and commands: the steps "Hide successful" folds away. */
export function stepIsQuiet(step: WorkStep): boolean {
  return step.state === "completed" && step.kind !== "edit" && (step.exitCode === undefined || step.exitCode === 0);
}

function durationText(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
}

export function LineCounts({ files, className }: { files: readonly ChangedFile[]; className?: string }) {
  const counts = totalLineCounts(files);
  if (!counts) return null;
  return (
    <span className={cx(styles.lineCounts, className)} aria-label={`${counts.additions} lines added, ${counts.deletions} removed`}>
      <span className={styles.added}>+{counts.additions}</span><span className={styles.removed}>−{counts.deletions}</span>
    </span>
  );
}

/**
 * One thing the agent did: icon, verb, target and what came of it. Output and the files of a
 * multi-file edit fold out; an edited file opens its diff.
 */
export const StepRow = memo(function StepRow({ id, step, current, open, setOpen }: {
  id: string; step: WorkStep; current: boolean; open: boolean; setOpen: (open: boolean) => void;
}) {
  const Icon = ICONS[step.kind];
  const files = step.files ?? [];
  const failed = step.state === "failed" || (step.exitCode !== undefined && step.exitCode !== 0);
  const expandable = !!step.output || files.length > 1;
  const singleFile = step.kind === "edit" && files.length === 1 && files[0].change !== "deleted" ? files[0] : undefined;
  const target = workStepTarget(step);
  return (
    <div id={`message-${id}`} className={cx(styles.step, failed && styles.stepFailed, current && styles.currentMatch)} data-state={step.state} data-kind={step.kind}>
      <div className={styles.stepLine}>
        <button type="button" className={styles.stepToggle} disabled={!expandable} aria-expanded={expandable ? open : undefined}
          onClick={() => setOpen(!open)} title={step.title}>
          <span className={styles.stepIcon}>{step.state === "running" ? <ArcSpinner size={12} stroke={1.75} /> : <Icon size={13} strokeWidth={1.8} />}</span>
          <span className={styles.stepVerb}>{workStepVerb(step)}</span>
          <span className={cx(styles.stepTarget, (step.kind === "command" || step.kind === "search") && styles.stepCode)}><Highlighted text={target} /></span>
          {step.detail && <span className={styles.stepDetail}>{step.detail}</span>}
        </button>
        <span className={styles.stepMeta}>
          {step.kind === "edit" && <LineCounts files={files} />}
          {step.exitCode !== undefined && step.exitCode !== 0 && <span className={styles.removed}>exit {step.exitCode}</span>}
          {step.state === "failed" && step.exitCode === undefined && <span className={styles.removed}>failed</span>}
          {step.state === "interrupted" && <span>interrupted</span>}
          {step.durationMs !== undefined && step.durationMs >= 100 && <span>{durationText(step.durationMs)}</span>}
          {singleFile && (
            <button type="button" className={styles.stepLink} onClick={() => revealChangedFile(singleFile.path)} title={`Show the changes to ${singleFile.path}`}>diff</button>
          )}
          {expandable && (open ? <ChevronDown size={11} strokeWidth={2.5} /> : <ChevronRight size={11} strokeWidth={2.5} />)}
        </span>
      </div>
      {open && files.length > 1 && (
        <ul className={styles.stepFiles}>
          {files.map((file) => (
            <li key={file.path}>
              <button type="button" className={styles.stepLink} disabled={file.change === "deleted"} onClick={() => revealChangedFile(file.path)}>
                <bdi>{file.path}</bdi>
              </button>
              <LineCounts files={[file]} />
            </li>
          ))}
        </ul>
      )}
      {open && step.output && <pre className={styles.stepOutput}>{step.output}</pre>}
    </div>
  );
});

/** A finished turn's plan: its progress, folded to one line until opened. */
export function PlanList({ plan, open, setOpen }: { plan: TurnPlan; open: boolean; setOpen: (open: boolean) => void }) {
  const { done, total } = planProgress(plan);
  return (
    <div className={styles.work}>
      <HoverButton padded={false} className={styles.workToggle} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={11} strokeWidth={2.5} /> : <ChevronRight size={11} strokeWidth={2.5} />}
        <span>Plan · {done} of {total} done</span>
      </HoverButton>
      {open && <PlanSteps plan={plan} />}
    </div>
  );
}

export function PlanSteps({ plan }: { plan: TurnPlan }) {
  return (
    <ol className={styles.planSteps}>
      {plan.steps.map((step, index) => (
        <li key={index} data-status={step.status}>
          {step.status === "completed" ? <CircleCheck size={13} /> : step.status === "inProgress" ? <CircleDot size={13} /> : <Circle size={13} />}
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  );
}

const CHANGE_LETTER: Record<ChangedFile["change"], string> = { added: "A", modified: "M", deleted: "D", renamed: "R" };
const SHOWN_FILES = 5;

/** What the turn changed in its checkout, with a way into the turn's own diff. */
export function TurnChangesCard({ changes, prompt }: { changes: TurnChanges; prompt: string }) {
  const files = changes.files;
  return (
    <section className={styles.changesCard} aria-label="Files changed in this turn">
      <header>
        <strong>{files.length === 1 ? "1 file changed" : `${files.length} files changed`}</strong>
        <LineCounts files={files} />
        <span className={styles.spacer} />
        <HoverButton className={styles.reviewTurn} help="Review what this turn changed" onClick={() => reviewTurn(changes, prompt)}>
          <GitCompare size={13} />Review turn
        </HoverButton>
      </header>
      <ul>
        {files.slice(0, SHOWN_FILES).map((file) => (
          <li key={file.path}>
            <span className={styles.changeLetter} data-change={file.change}>{CHANGE_LETTER[file.change]}</span>
            <button type="button" className={styles.stepLink} disabled={file.change === "deleted"} onClick={() => revealChangedFile(file.path)} title={file.path}>
              <bdi>{file.path}</bdi>
            </button>
            <LineCounts files={[file]} />
          </li>
        ))}
      </ul>
      {files.length > SHOWN_FILES && (
        <button type="button" className={styles.moreFiles} onClick={() => reviewTurn(changes, prompt)}>and {files.length - SHOWN_FILES} more</button>
      )}
    </section>
  );
}

/**
 * The agent's latest thought while it is thinking, as the first line of its reasoning summary.
 * Undefined when the turn is doing something else.
 */
export function thoughtLine(turn: ChatTurn): string | undefined {
  const last = turn.messages[turn.messages.length - 1];
  if (last?.role !== "reasoning") return undefined;
  const line = last.text.split("\n").map((l) => l.replace(/[*_#`]/g, "").trim()).find(Boolean);
  return line ? Array.from(line).slice(0, 100).join("") : undefined;
}
