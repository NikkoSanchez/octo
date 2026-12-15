import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, Bot, ChevronDown, ChevronRight, ListTodo, SquareTerminal, Workflow } from "lucide-react";
import type { AgentBackgroundOutput, AgentBackgroundTask } from "@octo/agents/model";
import { durationLabel } from "@octo/core";
import { useApp } from "../../state/app";
import { call, run } from "../../bridge";
import { BorderedButton, cx, HoverButton, WorkingIndicator } from "../controls";
import styles from "./chat.module.css";

const STATE_TITLES: Record<AgentBackgroundTask["state"], string> = {
  running: "Running", completed: "Completed", failed: "Failed", stopped: "Stopped", exited: "Exited",
};

function KindIcon({ kind }: { kind: AgentBackgroundTask["kind"] }) {
  switch (kind) {
    case "shell": return <SquareTerminal size={14} aria-label="Command" />;
    case "agent": return <Bot size={14} aria-label="Subagent" />;
    case "monitor": return <Activity size={14} aria-label="Monitor" />;
    case "workflow": return <Workflow size={14} aria-label="Workflow" />;
    default: return <ListTodo size={14} aria-label="Task" />;
  }
}

/** Re-renders once a second while `active`, for elapsed times. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function memory(kb: number): string {
  return kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb} KB`;
}

function facts(task: AgentBackgroundTask, now: number): string {
  const parts = [STATE_TITLES[task.state]];
  if (task.startedAt !== undefined) parts.push(durationLabel(Math.max(0, ((task.endedAt ?? now) - task.startedAt) / 1000)));
  if (task.pid !== undefined) parts.push(`PID ${task.pid}`);
  if (task.cpuPercent !== undefined) parts.push(`${task.cpuPercent.toFixed(1)}% CPU`);
  if (task.memoryKB !== undefined) parts.push(memory(task.memoryKB));
  return parts.join(" · ");
}

/**
 * The work the thread's CLI keeps running beside or after its turns: background commands,
 * monitors and subagents. Everything shown, and every stop, goes through the CLI itself.
 */
export function BackgroundTasks({ threadID }: { threadID: string }) {
  const data = useApp((s) => ({ tasks: s.backgroundTasks[threadID], notice: s.backgroundNotices[threadID] }));
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string>();
  const tasks = data.tasks ?? [];
  const running = tasks.filter((t) => t.state === "running").length;
  const ended = tasks.length - running;
  const now = useNow(open && running > 0);
  // Opening asks the CLI for a fresh list (Codex is polled; Claude pushes its changes).
  useEffect(() => { if (open) run("store", "refreshBackgroundTasks", threadID); }, [open, threadID]);
  if (tasks.length === 0) return null;
  const summary = [running > 0 ? `${running} running` : "Nothing running", ...(ended > 0 ? [`${ended} ended`] : [])].join(" · ");
  return (
    <div className={styles.background}>
      <div className={styles.backgroundHeader}>
        <HoverButton padded={false} className={styles.backgroundToggle} aria-expanded={open} aria-controls={`background-${threadID}`}
          aria-description="Show or hide this chat's background tasks" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={11} strokeWidth={2.5} /> : <ChevronRight size={11} strokeWidth={2.5} />}
          {running > 0 && <WorkingIndicator />}
          <strong>Background</strong><span>{summary}</span>
        </HoverButton>
        <span className={styles.spacer} />
        {open && running > 1 && <BorderedButton small onClick={() => run("store", "stopAllBackgroundTasks", threadID)}>Stop all</BorderedButton>}
        {open && ended > 0 && <BorderedButton small onClick={() => { setShown(undefined); run("store", "dismissEndedBackgroundTasks", threadID); }}>Clear ended</BorderedButton>}
      </div>
      {open && (
        <div id={`background-${threadID}`} className={styles.backgroundList}>
          {tasks.map((task) => (
            <div key={task.id} className={styles.backgroundTask}>
              <div className={styles.backgroundRow}>
                <span className={cx(styles.backgroundIcon, task.state === "running" && styles.backgroundRunning)}><KindIcon kind={task.kind} /></span>
                <div className={styles.backgroundText}>
                  <span className={cx(task.kind === "shell" && styles.backgroundCommand)} title={task.title}>{task.title}</span>
                  <small>{facts(task, now)}</small>
                  {task.detail && <small className={styles.backgroundDetail} title={task.detail}>{task.detail}</small>}
                </div>
                {task.hasOutput && (
                  <BorderedButton small aria-expanded={shown === task.id} onClick={() => setShown(shown === task.id ? undefined : task.id)}>
                    {shown === task.id ? "Hide output" : "Output"}
                  </BorderedButton>
                )}
                {task.canStop && <BorderedButton small help="Stop this task through the CLI" onClick={() => run("store", "stopBackgroundTask", threadID, task.id)}>Stop</BorderedButton>}
              </div>
              {shown === task.id && task.hasOutput && <TaskOutput threadID={threadID} taskID={task.id} live={task.state === "running"} />}
            </div>
          ))}
          {data.notice && <small className={styles.backgroundDetail}>{data.notice}</small>}
        </div>
      )}
    </div>
  );
}

// CSI and OSC sequences; the output is plain text, so control codes only get in the way.
const ESCAPES = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][0-9A-Za-z]|\r(?!\n)/g;

/** Polls the CLI for the task's output while it is shown and running. */
function TaskOutput({ threadID, taskID, live }: { threadID: string; taskID: string; live: boolean }) {
  const [output, setOutput] = useState<AgentBackgroundOutput>();
  const [error, setError] = useState<string>();
  const view = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useEffect(() => {
    let cancelled = false, timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const next = await call("store", "backgroundOutput", threadID, taskID);
        if (!cancelled) { setOutput(next); setError(undefined); }
      } catch (failure) {
        if (!cancelled) setError(failure instanceof Error ? failure.message : String(failure));
      }
      if (!cancelled && live) timer = setTimeout(read, 1500);
    };
    void read();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [threadID, taskID, live]);
  // Stay at the newest output unless the user scrolled up to read.
  useLayoutEffect(() => {
    const node = view.current;
    if (node && following.current) node.scrollTop = node.scrollHeight;
  }, [output?.text]);
  const text = output?.text.replace(ESCAPES, "") ?? "";
  return (
    <div className={styles.backgroundOutput}>
      {error ? <small className={styles.errorText}>{error}</small> : (
        <>
          <pre ref={view} aria-label="Task output" onScroll={(e) => {
            const node = e.currentTarget;
            following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
          }}>{output === undefined ? "Loading…" : text || "No output yet."}</pre>
          {output && (
            <small>
              {output.source}
              {output.truncated && ` Showing the end of ${output.totalBytes !== undefined ? `${Math.round(output.totalBytes / 1024)} KiB` : "a longer output"}.`}
            </small>
          )}
        </>
      )}
    </div>
  );
}
