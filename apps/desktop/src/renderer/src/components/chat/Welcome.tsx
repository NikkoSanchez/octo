import { useEffect, useState } from "react";
import { GitBranch, GitCommitHorizontal, History } from "lucide-react";
import { harnessTitle, threadActivityAt } from "@octo/core";
import { authStatusTitle } from "@octo/agents/model";
import { checkoutRoot, selectedProject, useApp, useAppPresentation } from "../../state/app";
import { useReview } from "../../state/review";
import { useUI } from "../../state/ui";
import { navigateThread } from "../../lib/workspace";
import { sidebarAge } from "../../lib/sidebar";
import { call } from "../../bridge";
import { ProviderIcon } from "../ProviderIcon";
import { ProjectPicker } from "./ProjectPicker";
import styles from "./chat.module.css";

/** A new conversation: where it will work, what happened here recently, and which agents are ready. */
export function Welcome({ threadID, projectChat }: { threadID: string; projectChat: boolean }) {
  return (
    <div className={styles.welcome}>
      <h1>{projectChat ? "What are we building?" : "What's on your mind?"}</h1>
      <ProjectPicker threadID={threadID} />
      <p>{projectChat
        ? "Start a conversation about this project. Select code in the review pane to attach precise context."
        : "Ask a question, explore an idea, or work through something. Your conversations live here in Chats."}</p>
      {projectChat && (
        <div className={styles.welcomeCards}>
          <CheckoutCard />
          <RecentHere threadID={threadID} />
        </div>
      )}
      <AgentsCard />
    </div>
  );
}

function CheckoutCard() {
  const root = useApp(checkoutRoot);
  const review = useReview((s) => (root ? s.checkouts[root] : undefined));
  const [head, setHead] = useState<{ hash: string; subject: string; date: number } | null>();
  useEffect(() => {
    if (!root) return;
    let current = true;
    call("review", "headCommit", root).then((commit) => { if (current) setHead(commit ?? null); }, () => { if (current) setHead(null); });
    return () => { current = false; };
  }, [root, review?.branch]);
  if (!root) return null;
  const files = review?.files.length ?? 0;
  const stat = review?.diffStat;
  return (
    <section className={styles.welcomeCard} aria-label="Checkout">
      <h2><GitBranch size={13} />{review?.branch || "Checkout"}</h2>
      <p>
        {files === 0 ? "No uncommitted changes" : files === 1 ? "1 uncommitted file" : `${files} uncommitted files`}
        {stat && (stat.additions > 0 || stat.deletions > 0) && <> · <span className={styles.added}>+{stat.additions}</span> <span className={styles.removed}>−{stat.deletions}</span></>}
      </p>
      {head && (
        <p className={styles.welcomeCommit} title={`${head.hash} ${head.subject}`}>
          <GitCommitHorizontal size={12} /><span>{head.subject}</span><time>{sidebarAge(head.date)}</time>
        </p>
      )}
      {head === null && <p className={styles.welcomeMuted}>No commits yet</p>}
    </section>
  );
}

function RecentHere({ threadID }: { threadID: string }) {
  const recent = useAppPresentation((s) => {
    const project = selectedProject(s);
    if (!project) return [];
    return project.threads
      .filter((t) => t.id !== threadID && t.messages.length > 0)
      .map((t) => ({ id: t.id, title: t.title, harness: t.harness, at: threadActivityAt(t) }))
      .sort((a, b) => b.at - a.at)
      .slice(0, 3)
      .map((t) => ({ ...t, projectID: project.id }));
  });
  if (!recent.length) return null;
  return (
    <section className={styles.welcomeCard} aria-label="Recent here">
      <h2><History size={13} />Recent here</h2>
      <ul className={styles.welcomeList}>
        {recent.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => navigateThread(t.id, t.projectID)} title={t.title}>
              <ProviderIcon harness={t.harness} size={12} /><span>{t.title}</span><time>{sidebarAge(t.at)}</time>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgentsCard() {
  const agents = useAppPresentation((s) => s.descriptors.map((d) => ({
    id: d.id, installed: !!d.executable,
    status: !d.executable ? "Not installed"
      : d.id === "claude" ? (s.claudeAuth ? authStatusTitle(s.claudeAuth) : s.checkingClaudeAuth ? "Checking sign-in…" : "Installed")
      : d.id === "codex" && /\d+\.\d+/.test(s.codexVersion) ? `Installed · ${s.codexVersion.match(/\d+\.\d+(\.\d+)?/)![0]}` : "Installed",
    signedOut: d.id === "claude" && s.claudeAuth?.loggedIn === false,
  })));
  if (!agents.length) return null;
  return (
    <section className={styles.welcomeAgents} aria-label="Agents">
      {agents.map((agent) => (
        <button key={agent.id} type="button" className={styles.welcomeAgent} data-ready={agent.installed && !agent.signedOut}
          title={agent.installed && !agent.signedOut ? `${harnessTitle(agent.id)} is ready` : `Set up ${harnessTitle(agent.id)} in Settings`}
          onClick={() => useUI.setState({ settings: "agents" })}>
          <ProviderIcon harness={agent.id} size={13} />
          <strong>{harnessTitle(agent.id)}</strong>
          <span>{agent.status}</span>
        </button>
      ))}
    </section>
  );
}
