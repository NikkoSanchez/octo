import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { chatTurns, turnUser, type ChatMessage } from "@octo/core";
import { useUI } from "../../state/ui";
import { cx, HoverButton } from "../controls";
import styles from "./chat.module.css";

interface Mark { id: string; top: number; height: number; edits: boolean; failed: boolean; prompt: string }

/** Turns are marked once there is enough to navigate. */
const MIN_TURNS = 3;
/** A prompt counts as passed once it is this far above the top edge. */
const PASSED = 12;

/**
 * Long-thread navigation over the transcript: the current turn's prompt pinned at the top once it
 * scrolls away, buttons and ⌥⌘↑/↓ for the previous and next prompt, and a rail of every turn with
 * the ones that edited files or failed marked.
 */
export function TranscriptNav({ scroller, content, messages, release }: {
  scroller: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; messages: ChatMessage[]; release: () => void;
}) {
  const prompts = useMemo(() => {
    const map = new Map<string, string>();
    for (const turn of chatTurns(messages)) {
      const user = turnUser(turn);
      if (user) map.set(turn.id, user.text.replace(/\s+/g, " ").trim() || "Attachment");
    }
    return map;
  }, [messages]);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [extent, setExtent] = useState({ scrollHeight: 1, clientHeight: 1, scrollTop: 0 });
  const measure = useRef(0);

  // Positions come from the rendered turns, so they follow folded work, images and resizing.
  const remeasure = useCallback(() => {
    if (measure.current) return;
    measure.current = requestAnimationFrame(() => {
      measure.current = 0;
      const node = scroller.current;
      if (!node) return;
      const sections = [...node.querySelectorAll<HTMLElement>("section[data-turn]")];
      setMarks(sections.map((section) => {
        const id = section.id.replace(/^turn-/, "");
        return {
          id, top: section.offsetTop, height: section.offsetHeight, prompt: prompts.get(id) ?? "",
          edits: section.dataset.edits !== undefined, failed: section.dataset.failed !== undefined,
        };
      }));
      setExtent({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, scrollTop: node.scrollTop });
    });
  }, [scroller, prompts]);

  useLayoutEffect(() => { remeasure(); }, [messages, remeasure]);
  useEffect(() => {
    const node = scroller.current, inner = content.current;
    if (!node || !inner) return;
    const resized = new ResizeObserver(remeasure);
    resized.observe(node); resized.observe(inner);
    const scrolled = () => setExtent({ scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, scrollTop: node.scrollTop });
    node.addEventListener("scroll", scrolled, { passive: true });
    return () => { resized.disconnect(); node.removeEventListener("scroll", scrolled); cancelAnimationFrame(measure.current); measure.current = 0; };
  }, [scroller, content, remeasure]);

  const reveal = useCallback((mark: Mark | undefined) => {
    const node = scroller.current;
    if (!mark || !node) return;
    release();
    node.scrollTo({ top: Math.max(0, mark.top - 8), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [scroller, release]);

  // The turn under the top edge; its prompt pins once it has scrolled out of view.
  const top = extent.scrollTop;
  const currentIndex = marks.findLastIndex((m) => m.top <= top + PASSED);
  const current = currentIndex >= 0 ? marks[currentIndex] : undefined;
  const pinned = current && top > current.top + PASSED && top < current.top + current.height - 40 ? current : undefined;
  const step = useCallback((delta: number) => {
    if (!marks.length) return;
    // Up from inside a turn goes to its own prompt first.
    if (delta < 0 && current && top > current.top + PASSED) { reveal(current); return; }
    const index = Math.min(marks.length - 1, Math.max(0, currentIndex + delta));
    reveal(marks[index]);
  }, [marks, current, currentIndex, top, reveal]);

  const promptStep = useUI((s) => s.promptStep);
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => { if (promptStep.request) stepRef.current(promptStep.delta); }, [promptStep]);

  if (marks.length < MIN_TURNS || extent.scrollHeight <= extent.clientHeight + 40) return null;
  const scale = extent.clientHeight / extent.scrollHeight;
  return (
    <>
      {pinned && (
        <div className={styles.stickyPrompt} data-testid="sticky-prompt">
          <button type="button" className={styles.stickyText} title="Scroll to this prompt" onClick={() => reveal(pinned)}>{pinned.prompt}</button>
          <span className={styles.stickyCount}>{currentIndex + 1} / {marks.length}</span>
          <HoverButton aria-label="Previous prompt" help="Previous prompt (⌥⌘↑)" onClick={() => step(-1)}><ChevronUp size={13} /></HoverButton>
          <HoverButton aria-label="Next prompt" help="Next prompt (⌥⌘↓)" disabled={currentIndex >= marks.length - 1} onClick={() => step(1)}><ChevronDown size={13} /></HoverButton>
        </div>
      )}
      <nav className={styles.rail} aria-label="Conversation outline">
        <span className={styles.railView} style={{ top: `${(extent.scrollTop / extent.scrollHeight) * 100}%`, height: `${scale * 100}%` }} />
        {marks.map((mark, index) => (
          <button key={mark.id} type="button" className={cx(styles.railMark, mark.edits && styles.railEdit, mark.failed && styles.railFailed, index === currentIndex && styles.railCurrent)}
            style={{ top: `${(mark.top / extent.scrollHeight) * 100}%` }} title={`${mark.prompt}${mark.failed ? " · failed" : mark.edits ? " · edited files" : ""}`}
            aria-label={`Prompt ${index + 1}: ${mark.prompt}`} onClick={() => reveal(mark)} />
        ))}
      </nav>
    </>
  );
}
