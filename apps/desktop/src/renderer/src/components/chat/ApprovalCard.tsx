import { useState, type KeyboardEvent } from "react";
import { ChevronDown, ChevronRight, Hand, ListChecks } from "lucide-react";
import { harnessTitle, planProgress, type HarnessID, type TurnPlan } from "@octo/core";
import type { PendingApproval } from "../../../../shared/state";
import { run } from "../../bridge";
import { BorderedButton, PrimaryButton } from "../controls";
import { LineCounts, PlanSteps } from "./WorkSteps";
import styles from "./chat.module.css";

function heading(approval: PendingApproval, harness: HarnessID): string {
  const agent = harnessTitle(harness);
  const files = approval.files?.length ?? 0;
  switch (approval.kind) {
    case "command": return `${agent} wants to run a command`;
    case "fileChange": return files === 1 ? `${agent} wants to change a file` : files > 1 ? `${agent} wants to change ${files} files` : `${agent} wants to change files`;
    default: return approval.title;
  }
}

/**
 * A provider asking before it acts: what it will run or change, where, and why. Declining can
 * carry a reply telling the agent what to do instead; nothing is sent until a button or key is used.
 */
export function ApprovalCard({ approval, threadID, harness }: { approval: PendingApproval; threadID: string; harness: HarnessID }) {
  const [reply, setReply] = useState("");
  const [answered, setAnswered] = useState(false);
  const answer = (allow: boolean) => {
    if (answered) return;
    setAnswered(true);
    run("store", "answer", approval.id, threadID, allow, allow ? undefined : reply.trim() || undefined);
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    answer(e.metaKey);
  };
  const files = approval.files ?? [];
  const structured = !!approval.command || files.length > 0;
  return (
    <section className={styles.approval} aria-label={approval.title}>
      <h3><Hand size={15} />{heading(approval, harness)}</h3>
      {approval.command && <pre className={styles.approvalCommand}>{approval.command}</pre>}
      {!structured && approval.detail && <pre>{approval.detail}</pre>}
      {(approval.cwd || approval.reason) && (
        <dl className={styles.approvalFacts}>
          {approval.cwd && <><dt>In</dt><dd title={approval.cwd}><bdi>{approval.cwd}</bdi></dd></>}
          {approval.reason && <><dt>Why</dt><dd>{approval.reason}</dd></>}
        </dl>
      )}
      {files.length > 0 && (
        <ul className={styles.approvalFiles}>
          {files.map((file) => (
            <li key={file.path}><bdi>{file.path}</bdi><LineCounts files={[file]} /></li>
          ))}
        </ul>
      )}
      <input className={styles.approvalReply} aria-label="Reply when declining" placeholder="Decline with a reply: tell the agent what to do instead"
        value={reply} disabled={answered} onChange={(e) => setReply(e.target.value)} onKeyDown={keys} />
      <div className={styles.actions}>
        <small className={styles.approvalKeys}>⏎ {reply.trim() ? "Decline and reply" : "Decline"} · ⌘⏎ Allow once</small>
        <BorderedButton disabled={answered} onClick={() => answer(false)}>{reply.trim() ? "Decline and Reply" : "Decline"}</BorderedButton>
        <PrimaryButton disabled={answered} onClick={() => answer(true)}>Allow Once</PrimaryButton>
      </div>
    </section>
  );
}

/** The running turn's plan, pinned above the composer: progress and the current step, unfolding to every step. */
export function PlanStrip({ plan }: { plan: TurnPlan }) {
  const [open, setOpen] = useState(false);
  const { done, total, current } = planProgress(plan);
  return (
    <section className={styles.planStrip} aria-label="Plan">
      <button type="button" className={styles.planHeader} aria-expanded={open} onClick={() => setOpen(!open)}>
        <ListChecks size={14} className={styles.planIcon} />
        <strong>Plan</strong>
        <span className={styles.planCount}>{done} of {total}</span>
        <span className={styles.planBar} aria-hidden="true"><span style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></span>
        <span className={styles.planCurrent}>{!open && current?.text}</span>
        {open ? <ChevronDown size={12} strokeWidth={2.5} /> : <ChevronRight size={12} strokeWidth={2.5} />}
      </button>
      {open && <div className={styles.planBody}><PlanSteps plan={plan} /></div>}
    </section>
  );
}
