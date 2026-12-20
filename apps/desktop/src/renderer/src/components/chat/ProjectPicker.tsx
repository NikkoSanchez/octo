import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, MessageSquare, Search } from "lucide-react";
import { chatsProject, orderedProjects } from "@octo/core";
import { useAppPresentation } from "../../state/app";
import { useUI } from "../../state/ui";
import { call } from "../../bridge";
import { HoverButton } from "../controls";
import { ProjectFolderIcon } from "../icons";
import { Popover } from "../Popover";
import styles from "./chat.module.css";

interface Choice { id: string; name: string; detail: string; chats: boolean }

/**
 * Chooses where a conversation that hasn't started runs: a project's checkout or Chats. Choosing
 * moves the thread, with its draft, into that project and selects it there.
 */
export function ProjectPicker({ threadID }: { threadID: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const info = useAppPresentation((s) => {
    const owner = s.archive.projects.find((p) => p.threads.some((t) => t.id === threadID));
    const chats = chatsProject(s.archive);
    const choices: Choice[] = [
      ...(chats ? [{ id: chats.id, name: "No project", detail: "Chats", chats: true }] : []),
      ...orderedProjects(s.archive).map((p) => ({ id: p.id, name: p.name, detail: p.rootPath, chats: false })),
    ];
    const draft = s.drafts[threadID];
    return {
      current: owner?.id, currentName: owner?.isChatCollection ? "No project" : owner?.name ?? "", chats: owner?.isChatCollection ?? false,
      choices, busy: s.running.includes(threadID) || (s.queued[threadID]?.length ?? 0) > 0 || s.importingFiles.includes(threadID),
      captured: (draft?.code.length ?? 0) + (draft?.annotations.length ?? 0) > 0,
    };
  });
  if (!info.current) return null;
  return (
    <>
      <HoverButton ref={button} className={styles.projectPicker} aria-haspopup="dialog" aria-expanded={open}
        help={info.chats ? "Choose a project for this conversation" : "Move this conversation to another project"}
        aria-label={`Project: ${info.currentName}. Choose project`} data-testid="project-picker" onClick={() => setOpen((v) => !v)}>
        {info.chats ? <MessageSquare size={15} /> : <ProjectFolderIcon open size={16} />}
        <span>{info.currentName}</span>
        <ChevronDown size={12} strokeWidth={2.5} />
      </HoverButton>
      {open && (
        <Popover anchor={button} label="Choose project" width={300} close={() => setOpen(false)}>
          <ProjectList threadID={threadID} current={info.current} choices={info.choices} busy={info.busy} captured={info.captured} dismiss={() => setOpen(false)} />
        </Popover>
      )}
    </>
  );
}

/** Searchable projects. Arrow keys move the highlight; Return chooses. */
function ProjectList({ threadID, current, choices, busy, captured, dismiss }: {
  threadID: string; current: string; choices: Choice[]; busy: boolean; captured: boolean; dismiss: () => void;
}) {
  const [query, setQuery] = useState(""), [highlighted, setHighlighted] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = choices.filter((c) => !needle || c.name.toLowerCase().includes(needle) || c.detail.toLowerCase().includes(needle));
  const blocked = busy || captured;

  useEffect(() => { list.current?.querySelector(`[data-index="${highlighted}"]`)?.scrollIntoView({ block: "nearest" }); }, [highlighted]);

  const choose = (id: string) => {
    if (id === current) { dismiss(); return; }
    if (blocked) return;
    dismiss();
    void call("store", "moveDraftThread", threadID, id).then(() => useUI.getState().focusComposer())
      .catch((error) => useUI.getState().showError(String(error)));
  };

  return (
    <div className={styles.projectList}>
      {choices.length > 6 && (
        <label className={styles.projectSearch}>
          <Search size={13} />
          <input autoFocus data-plain aria-label="Search projects" placeholder="Search projects…" value={query}
            onChange={(e) => { setQuery(e.target.value); setHighlighted(0); }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setHighlighted((i) => Math.min(i + 1, Math.max(0, matches.length - 1))); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setHighlighted((i) => Math.max(i - 1, 0)); }
              else if (e.key === "Enter" && matches[highlighted]) { e.preventDefault(); choose(matches[highlighted].id); }
            }} />
        </label>
      )}
      {busy && <p className={styles.projectNote}>This conversation is starting, so it stays in this project.</p>}
      {!busy && captured && <p className={styles.projectNote}>Remove the attached code and browser captures to change projects. They belong to this project's checkout.</p>}
      <div ref={list} className={styles.projectOptions} role="listbox" aria-label="Projects">
        {!matches.length && <p className={styles.projectNote}>No matching projects</p>}
        {matches.map((choice, index) => (
          <HoverButton key={choice.id} data-index={index} role="option" aria-selected={choice.id === current} selected={choices.length > 6 && index === highlighted}
            className={styles.projectOption} disabled={blocked && choice.id !== current} title={choice.chats ? undefined : choice.detail}
            autoFocus={choices.length <= 6 && choice.id === current} onClick={() => choose(choice.id)}
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
              const at = buttons.indexOf(e.currentTarget);
              buttons[Math.min(Math.max(at + (e.key === "ArrowDown" ? 1 : -1), 0), buttons.length - 1)]?.focus();
            }}>
            {choice.chats ? <MessageSquare size={15} /> : <ProjectFolderIcon open={false} size={16} />}
            <span className={styles.projectName}>{choice.name}</span>
            {choice.id === current && <Check size={14} className={styles.projectCurrent} />}
          </HoverButton>
        ))}
      </div>
    </div>
  );
}
