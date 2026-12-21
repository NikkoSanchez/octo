import { useState, type ComponentPropsWithRef, type CSSProperties, type ReactNode } from "react";
import type { HarnessID } from "@octo/core";
import { ChevronDown, ChevronsUpDown } from "lucide-react";
import { useUI } from "../state/ui";
import { popup, separator, type MenuSpec } from "../lib/menu";
import { ProviderIcon } from "./ProviderIcon";
import { HELD_HINTS } from "../lib/shortcuts";
import styles from "./controls.module.css";

/** React 19 passes `ref` as a prop, so spreading the props forwards it to the button. */
type ButtonProps = ComponentPropsWithRef<"button"> & { help?: string };
const cx = (...names: (string | false | undefined | null)[]) => names.filter(Boolean).join(" ");

/** A button that stays plain until hovered, then shows a soft rounded wash. */
export function HoverButton({ padded = true, selected = false, chevron = false, className, help, children, ...props }: ButtonProps & { padded?: boolean; selected?: boolean; chevron?: boolean }) {
  return (
    <button type="button" title={help} {...props} className={cx(styles.hover, !padded && styles.flush, selected && styles.selected, className)}>
      {children}
      {chevron && <ChevronDown size={9} strokeWidth={3} className={styles.chevron} />}
    </button>
  );
}

/** A bare glyph in a card's top corner; `active` draws it in the accent, as for an open panel. */
export function CornerButton({ active = false, className, help, children, ...props }: ButtonProps & { active?: boolean }) {
  return <button type="button" title={help} {...props} className={cx(styles.corner, active && styles.active, className)}>{children}</button>;
}

/** A 32×28 capsule in a toolbar or control row; `active` draws the glyph in the accent. */
export function ToolbarButton({ active = false, className, help, children, ...props }: ButtonProps & { active?: boolean }) {
  return <button type="button" title={help} {...props} className={cx(styles.toolbar, active && styles.active, className)}>{children}</button>;
}

/** A labelled capsule on a field-coloured track, as for Open in. */
export function CapsuleButton({ className, help, children, ...props }: ButtonProps) {
  return <button type="button" title={help} {...props} className={cx(styles.capsule, className)}>{children}</button>;
}

/** A round or capsule control floating on glass, as in the sidebar footer. */
export function GlassButton({ className, help, children, style, ...props }: ButtonProps) {
  return <button type="button" title={help} {...props} style={style} className={cx(styles.glassButton, className)}>{children}</button>;
}

export function PrimaryButton({ pill = false, small = false, className, help, children, ...props }: ButtonProps & { pill?: boolean; small?: boolean }) {
  return <button type="button" title={help} {...props} className={cx(styles.primary, pill && styles.pill, small && styles.small, className)}>{children}</button>;
}

export function BorderedButton({ small = false, className, help, children, ...props }: ButtonProps & { small?: boolean }) {
  return <button type="button" title={help} {...props} className={cx(styles.bordered, small && styles.small, className)}>{children}</button>;
}

/** A segmented capsule: the selected segment is raised on the track. */
export function CapsulePicker<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; title: string }[]; onChange: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className={styles.picker}>
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value}
          className={cx(styles.segment, option.value === value && styles.on)} onClick={() => onChange(option.value)}>
          {option.title}
        </button>
      ))}
    </div>
  );
}

export interface MenuSelectOption<T extends string> { value: T; title: string; detail?: string; group?: string }

/**
 * A pop-up button in place of `<select>`, whose closed control Chromium draws: the choice and an
 * up/down chevron, opening a native menu with the choice checked. Options sharing a `group` are
 * listed under that header; `detail` becomes the item's tooltip.
 */
export function MenuSelect<T extends string>({ label, value, options, onChange, placeholder = "Choose…", disabled, className }: {
  label: string; value: T | undefined; options: MenuSelectOption<T>[]; onChange: (value: T) => void; placeholder?: string; disabled?: boolean; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);
  const show = (anchor: Element) => {
    const items: MenuSpec[] = [];
    let group: string | undefined;
    for (const option of options) {
      if (option.group !== group) {
        if (items.length) items.push(separator);
        if (option.group) items.push({ type: "header", label: option.group });
        group = option.group;
      }
      items.push({ label: option.title, checked: option.value === value, toolTip: option.detail, action: () => { if (option.value !== value) onChange(option.value); } });
    }
    setOpen(true);
    void popup(items, anchor).finally(() => setOpen(false));
  };
  return (
    <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${current?.title ?? placeholder}`} title={current?.detail}
      disabled={disabled} className={cx(styles.popupButton, className)} onClick={(e) => show(e.currentTarget)}>
      <span className={cx(styles.popupValue, !current && styles.placeholder)}>{current?.title ?? placeholder}</span>
      <ChevronsUpDown size={12} strokeWidth={2.25} className={styles.popupChevrons} />
    </button>
  );
}

/** A floating card after the macOS 26 Messages sidebar, drawn flat with a translucent fill. */
export function GlassPanel({ className, style, children }: { className?: string; style?: CSSProperties; children: ReactNode }) {
  return <div className={cx(styles.panel, className)} style={style}>{children}</div>;
}

/**
 * A provider mark on a monogram circle. While the thread works an arc spinner circles it; `badge`
 * sits on its lower trailing edge, for a state such as waiting on approval.
 */
export function ThreadAvatar({ harness, size = 36, running = false, outline, badge }: { harness: HarnessID; size?: number; running?: boolean; outline?: string; badge?: ReactNode }) {
  const gap = size <= 24 ? 3 : 4;
  return (
    <span className={styles.avatar} style={{ width: size, height: size }} aria-hidden="true">
      <ProviderIcon harness={harness} size={size <= 24 ? 12 : size * 0.5} />
      {running && <ArcSpinner size={size + gap * 2} stroke={size <= 24 ? 1.75 : 2} color={outline} className={styles.avatarSpinner} style={{ inset: -gap }} />}
      {badge && <span className={styles.avatarBadge}>{badge}</span>}
    </span>
  );
}

/**
 * An arc that lengthens and shortens as it circles, with the turn itself easing faster and slower,
 * so it reads as motion rather than a fixed segment on a wheel. The track is a faint full ring.
 * Reduce Motion and an inactive window hold it still as a three-quarter arc.
 */
export function ArcSpinner({ size = 14, stroke = 2, color, track = true, label, className, style }: {
  size?: number; stroke?: number; color?: string; track?: boolean; label?: string; className?: string; style?: CSSProperties;
}) {
  const r = (size - stroke) / 2;
  return (
    <svg className={cx(styles.arc, className)} width={size} height={size} viewBox={`0 0 ${size} ${size}`}
      style={{ ...style, ...(color ? { "--arc-color": color } : {}) } as CSSProperties}
      role={label ? "progressbar" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {track && <circle className={styles.arcTrack} cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />}
      <circle className={styles.arcHead} cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} pathLength={100} />
    </svg>
  );
}

export function TypingIndicator() {
  return <span className={styles.dots} aria-hidden="true"><span /><span /><span /></span>;
}

/** A live dot whose soft ring expands and fades; Reduce Motion keeps it still. */
export function WorkingIndicator({ icon }: { icon?: ReactNode }) {
  if (icon) return <span className={styles.pulse} role="img" aria-label="Working">{icon}</span>;
  return <span className={styles.live} role="img" aria-label="Working" />;
}

export function ShimmerText({ children, size = 13 }: { children: ReactNode; size?: number }) {
  return <span className={styles.shimmer} style={{ fontSize: size }}>{children}</span>;
}

export function Spinner({ label }: { label?: string }) {
  return <ArcSpinner size={14} stroke={2} color="var(--secondary)" label={label} className={styles.spinner} />;
}

export function EmptyState({ icon, title, description, children }: { icon?: ReactNode; title: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.empty}>
      {icon && <div className={styles.emptyIcon}>{icon}</div>}
      <div className={styles.emptyTitle}>{title}</div>
      {description && <div className={styles.emptyDescription}>{description}</div>}
      {children && <div className={styles.emptyActions}>{children}</div>}
    </div>
  );
}

/**
 * A command's shortcut badged while ⌘ is held, for the few commands in `HELD_HINTS`. `leading` sits
 * beside the control, for a button whose neighbour's badge already takes the space above.
 */
export function ShortcutHint({ command, placement = "above", active = true }: { command: string; placement?: "above" | "leading"; active?: boolean }) {
  const shown = useUI((s) => s.shortcutHints);
  const text = HELD_HINTS[command];
  if (!shown || !active || !text) return null;
  return <span className={cx(styles.hint, placement === "leading" && styles.leading)} aria-hidden="true">{[...text].join(" ")}</span>;
}

export { cx };
