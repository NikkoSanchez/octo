import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowDown, ChevronDown, ChevronUp } from "lucide-react";
import { chatTurns, turnUser, type ChatMessage } from "@octo/core";
import { useUI } from "../../state/ui";
import { ArcSpinner, cx, HoverButton } from "../controls";
import styles from "./chat.module.css";

interface Mark { id: string; top: number; height: number; edits: boolean; failed: boolean; prompt: string }

/** Turns are marked once there is enough to navigate. */
const MIN_TURNS = 3;
/** A prompt counts as passed once it is this far above the top edge. */
const PASSED = 12;
/** Hovering a rail mark previews its prompt after this long (the native tooltip waits about two seconds). */
const PREVIEW_DELAY = 500;

/**
 * Long-thread navigation over the transcript: a rail of every turn with the ones that edited files or
 * failed marked, ⌥⌘↑/↓ for the previous and next prompt, and the Scroll to end pill shown while not
 * following, which in long threads also steps between prompts and previews the current one.
 */
export function TranscriptNav({ scroller, content, messages, release, following, running, resume }: {
  scroller: RefObject<HTMLDivElement | null>; content: RefObject<HTMLDivElement | null>; messages: ChatMessage[]; release: () => void;
  following: boolean; running: boolean; resume: () => void;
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

  // The turn under the top edge; above the first turn, the first.
  const top = extent.scrollTop;
  const currentIndex = marks.length ? Math.max(0, marks.findLastIndex((m) => m.top <= top + PASSED)) : -1;
  const current = currentIndex >= 0 ? marks[currentIndex] : undefined;
  // Hovering or focusing the pill's count previews the current prompt.
  const [peeking, setPeeking] = useState(false);
  useEffect(() => { if (following) setPeeking(false); }, [following]);
  const step = useCallback((delta: number) => {
    if (!marks.length) return;
    // Up from inside a turn goes to its own prompt first.
    if (delta < 0 && current && top > current.top + PASSED) { reveal(current); return; }
    const index = Math.min(marks.length - 1, Math.max(0, currentIndex + delta));
    reveal(marks[index]);
  }, [marks, current, currentIndex, top, reveal]);

  const [preview, setPreview] = useState<{ index: number; top: number }>();
  const previewTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hover = (index: number, target: HTMLElement) => {
    clearTimeout(previewTimer.current);
    // Once a preview shows, moving to another mark updates it at once.
    if (preview) { setPreview({ index, top: target.offsetTop }); return; }
    previewTimer.current = setTimeout(() => setPreview({ index, top: target.offsetTop }), PREVIEW_DELAY);
  };
  const leave = () => { clearTimeout(previewTimer.current); setPreview(undefined); };
  useEffect(() => () => clearTimeout(previewTimer.current), []);

  const promptStep = useUI((s) => s.promptStep);
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => { if (promptStep.request) stepRef.current(promptStep.delta); }, [promptStep]);

  const navigable = marks.length >= MIN_TURNS && extent.scrollHeight > extent.clientHeight + 40;
  const scale = extent.clientHeight / extent.scrollHeight;
  return (
    <>
      {!following && (
        <div className={styles.followDock}>
          {navigable && peeking && current && <div className={styles.followPreview} data-testid="prompt-preview" aria-hidden="true">{current.prompt}</div>}
          <div className={styles.followPill}>
            {navigable && current && (
              <>
                <HoverButton aria-label="Previous prompt" help="Previous prompt (⌥⌘↑)" onClick={() => step(-1)}><ChevronUp size={13} /></HoverButton>
                <button type="button" className={styles.followCount} aria-label={`Prompt ${currentIndex + 1} of ${marks.length}: ${current.prompt}`}
                  onClick={() => reveal(current)} onPointerEnter={() => setPeeking(true)} onPointerLeave={() => setPeeking(false)}
                  onFocus={() => setPeeking(true)} onBlur={() => setPeeking(false)}>
                  {currentIndex + 1} / {marks.length}
                </button>
                <HoverButton aria-label="Next prompt" help="Next prompt (⌥⌘↓)" disabled={currentIndex >= marks.length - 1} onClick={() => step(1)}><ChevronDown size={13} /></HoverButton>
                <span className={styles.followDivider} />
              </>
            )}
            <button type="button" className={styles.followEnd} title="Scroll to the latest message and follow new output" onClick={resume}
              aria-label={running ? "Working · Scroll to end" : "Scroll to end"}>
              {running ? <ArcSpinner size={13} /> : <ArrowDown size={13} />}
              {running ? "Working · Scroll to end" : "Scroll to end"}
            </button>
          </div>
        </div>
      )}
      {navigable && <nav className={styles.rail} aria-label="Conversation outline">
        <span className={styles.railView} style={{ top: `${(extent.scrollTop / extent.scrollHeight) * 100}%`, height: `${scale * 100}%` }} />
        {marks.map((mark, index) => (
          <button key={mark.id} type="button" className={cx(styles.railMark, mark.edits && styles.railEdit, mark.failed && styles.railFailed, index === currentIndex && styles.railCurrent)}
            style={{ top: `${(mark.top / extent.scrollHeight) * 100}%` }}
            aria-label={`Prompt ${index + 1}: ${mark.prompt}`} onClick={() => { leave(); reveal(mark); }}
            onPointerEnter={(e) => hover(index, e.currentTarget)} onPointerLeave={leave} onFocus={(e) => hover(index, e.currentTarget)} onBlur={leave} />
        ))}
        {preview && marks[preview.index] && (
          <div className={styles.railPreview} style={{ top: preview.top }} aria-hidden="true">
            <span className={styles.railPreviewIndex}>{preview.index + 1}</span>
            <span className={styles.railPreviewText}>{marks[preview.index].prompt}</span>
            {(marks[preview.index].failed || marks[preview.index].edits) && (
              <span className={cx(styles.railPreviewTag, marks[preview.index].failed ? styles.removed : styles.added)}>{marks[preview.index].failed ? "failed" : "edited files"}</span>
            )}
          </div>
        )}
      </nav>}
    </>
  );
}
