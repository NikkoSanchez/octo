import { useEffect, type ReactNode } from "react";
import { ArrowUpRight, CircleCheck, Command, Keyboard, Palette, RefreshCw, SquareTerminal } from "lucide-react";
import { APP_THEMES, harnessTitle, syntaxColor, themeIsDark, themePalette, themeSyntax, themeTitle, type AppTheme, type SyntaxRole } from "@octo/core";
import { useApp } from "../../state/app";
import { useTerminal } from "../../state/terminal";
import { useUI, type SettingsTab } from "../../state/ui";
import { mappedGhosttyTheme } from "../../terminal/config";
import { run } from "../../bridge";
import type { NotificationMode } from "../../../../shared/state";
import { BorderedButton, MenuSelect, cx, type MenuSelectOption } from "../controls";
import { ProviderIcon } from "../ProviderIcon";
import { Sheet } from "./Sheet";
import styles from "./overlays.module.css";

const TABS: { id: SettingsTab; title: string; icon: ReactNode }[] = [
  { id: "appearance", title: "Appearance", icon: <Palette size={18} /> },
  { id: "keyboard", title: "Keyboard", icon: <Keyboard size={18} /> },
  { id: "agents", title: "Agents", icon: <SquareTerminal size={18} /> },
];

/** Settings (⌘,): a toolbar of panes over the chosen pane. */
export function Settings({ tab }: { tab: SettingsTab }) {
  return (
    <Sheet label="Settings" width={680} close={() => useUI.setState({ settings: null })} closeOnBackdrop className={styles.settingsSheet}>
      <nav className={styles.settingsTabs} aria-label="Settings panes">
        {TABS.map((item) => (
          <button key={item.id} type="button" aria-current={tab === item.id ? "page" : undefined} className={cx(tab === item.id && styles.currentTab)}
            onClick={() => useUI.setState({ settings: item.id })}>{item.icon}<span>{item.title}</span></button>
        ))}
      </nav>
      <div className={styles.settingsBody}>
        {tab === "appearance" && <Appearance />}
        {tab === "keyboard" && <Shortcuts />}
        {tab === "agents" && <Agents />}
      </div>
    </Sheet>
  );
}

/** A titled group of rows on one card, after macOS System Settings, with an optional note beneath. */
function Section({ title, footer, children }: { title?: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.formSection}>
      {title && <h3>{title}</h3>}
      <div className={styles.formGroup}>{children}</div>
      {footer && <small className={styles.formFooter}>{footer}</small>}
    </section>
  );
}

/** A setting: its name and explanation leading, its value or controls trailing. */
function Row({ title, detail, icon, children }: { title: ReactNode; detail?: ReactNode; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div className={styles.formRow}>
      {icon && <span className={styles.rowIcon}>{icon}</span>}
      <div className={styles.rowText}>
        <span className={styles.rowTitle}>{title}</span>
        {detail && <span className={styles.rowDetail}>{detail}</span>}
      </div>
      {children !== undefined && <div className={styles.rowControl}>{children}</div>}
    </div>
  );
}

function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={cx(styles.status, ok && styles.statusOK)}>{children}</span>;
}

/** A menu for quick keyboard choice, then preview cards grouped into Automatic, Light and Dark. */
function Appearance() {
  const theme = useApp((s) => s.theme), dark = useApp((s) => s.systemDark);
  const terminal = useTerminal((s) => s.config);
  const light = APP_THEMES.filter((t) => themeIsDark(t) === false), darkThemes = APP_THEMES.filter((t) => themeIsDark(t) === true);
  const select = (next: AppTheme) => run("store", "setTheme", next);
  const mapped = terminal?.theme ? mappedGhosttyTheme(terminal.theme, dark) : undefined;
  const options: MenuSelectOption<AppTheme>[] = [
    { value: "system", title: themeTitle("system") },
    ...light.map((t) => ({ value: t, title: themeTitle(t), group: "Light" })),
    ...darkThemes.map((t) => ({ value: t, title: themeTitle(t), group: "Dark" })),
  ];
  return <>
    <Section>
      <Row title="Color theme" detail="Applies immediately to Octo, code previews and terminal colors. Neovim keeps its own theme.">
        <MenuSelect label="Theme" value={theme} options={options} onChange={select} />
      </Row>
    </Section>
    <section className={styles.gallery}>
      <h3>Automatic</h3>
      <div className={styles.themeGrid}><ThemeCard theme="system" selected={theme === "system"} select={select} /></div>
      <small className={styles.formFooter}>Follows your Mac’s light or dark appearance and uses your Ghostty configuration where supported.</small>
    </section>
    <section className={styles.gallery}><h3>Light</h3><div className={styles.themeGrid}>{light.map((t) => <ThemeCard key={t} theme={t} selected={theme === t} select={select} />)}</div></section>
    <section className={styles.gallery}><h3>Dark</h3><div className={styles.themeGrid}>{darkThemes.map((t) => <ThemeCard key={t} theme={t} selected={theme === t} select={select} />)}</div></section>
    <Section title="Terminal" footer={<>The terminal reads the font, size and theme from your Ghostty configuration. Other Ghostty settings do not apply.{terminal?.diagnostics.map((line) => <span key={line} className={styles.diagnostic}>{line}</span>)}</>}>
      <Row title="Font"><span className={styles.value}>{terminal?.fontFamily ?? "System monospace"} · {terminal?.fontSize ?? 12} pt</span></Row>
      <Row title="Theme"><span className={styles.value}>
        {!terminal?.theme ? "Follows the app theme" : mapped ? `Ghostty theme: ${themeTitle(mapped)}` : `“${terminal.theme}” is not available; follows the app theme`}
      </span></Row>
    </Section>
  </>;
}

const PREVIEW: [string, SyntaxRole | "text"][][] = [
  [["let ", "keyword"], ["idea", "text"], [" = ", "operatorSymbol"], ["\"Octo\"", "string"]],
  [["run", "function"], ["(", "punctuation"], ["42", "number"], [")", "punctuation"]],
];

function ThemeCard({ theme, selected, select }: { theme: AppTheme; selected: boolean; select: (theme: AppTheme) => void }) {
  const palette = themePalette(theme), syntax = themeSyntax(theme);
  const c = (hex: string) => `#${hex}`;
  return (
    <button type="button" className={cx(styles.themeCard, selected && styles.themeSelected)} aria-pressed={selected} aria-label={themeTitle(theme)}
      aria-description={themeIsDark(theme) === undefined ? "Follows macOS" : themeIsDark(theme) ? "Dark" : "Light"} onClick={() => select(theme)}>
      {palette && syntax ? (
        <span className={styles.preview}>
          <span className={styles.previewSidebar} style={{ background: c(palette.mantle) }}>
            {[true, false, false].map((rowSelected, i) => (
              <span key={i} className={styles.previewRow} style={rowSelected ? { background: c(palette.listSelection), boxShadow: `inset 0 0 0 0.75px ${c(palette.activeBorder)}` } : undefined}>
                <i style={{ background: c(palette.overlay0) }} />
                <span>
                  <b style={{ width: 24, background: rowSelected ? c(palette.listSelectionText) : c(palette.text), opacity: rowSelected ? 1 : 0.75 }} />
                  <b style={{ width: 18, background: rowSelected ? c(palette.listSelectionText) : c(palette.secondary), opacity: 0.6 }} />
                </span>
              </span>
            ))}
          </span>
          <span className={styles.previewCode} style={{ background: c(palette.base) }}>
            {PREVIEW.map((line, i) => (
              <span key={i}>{line.map(([text, role], j) => (
                <span key={j} style={{ color: role === "text" ? c(palette.text) : c(syntaxColor(syntax, role)), fontStyle: role !== "text" && syntax.italic.includes(role) ? "italic" : undefined }}>{text}</span>
              ))}</span>
            ))}
            <span style={{ color: c(syntaxColor(syntax, "comment")), fontStyle: syntax.italic.includes("comment") ? "italic" : undefined }}>// {palette.isDark ? "dark" : "light"}</span>
            <span className={styles.previewDots}>{[palette.red, palette.yellow, palette.green, palette.blue, palette.accent].map((color, i) => <i key={i} style={{ background: c(color) }} />)}</span>
          </span>
        </span>
      ) : (
        // System: native light and dark halves with the Mac's accent, which also fills selected rows.
        <span className={styles.preview}>
          {[false, true].map((dark) => (
            <span key={String(dark)} className={styles.systemHalf} style={{ background: dark ? "#242424" : "#f7f7f7", color: dark ? "#fff" : "#000" }}>
              <span className={styles.systemSelection}><b /></span>
              <b style={{ width: 44, opacity: 0.25 }} /><b style={{ width: 36, opacity: 0.15 }} />
              <strong>Aa</strong>
            </span>
          ))}
        </span>
      )}
      <span className={styles.themeName}>{themeTitle(theme)}{selected && <CircleCheck size={14} className={styles.check} />}</span>
    </button>
  );
}

const SHORTCUT_GROUPS: [string, [string, string][]][] = [
  ["Navigate & create", [["Search chats", "⌘K"], ["Switch project", "⇧⌘K"], ["Find in current thread", "⌘F"], ["Next / previous matching message", "⌘G / ⇧⌘G"], ["New thread / add project", "⌘N / ⇧⌘O"], ["Find file / command palette", "⌘P / ⇧⌘P"], ["Previous / next thread", "⌥⌘[ / ⌥⌘]"]]],
  ["Workspace", [["Toggle left sidebar / review panel", "⌘B / ⌥⌘B"], ["Focus composer / show changes / show files", "⌘1 / ⌘2 / ⌘3"], ["Focus code preview", "⌘4"], ["Show browser", "⌘5"], ["Toggle terminal", "⌘J"], ["Settings", "⌘,"]]],
  ["Conversation & review", [["Send message / new line (composer)", "Return / ⇧Return"], ["Send message / stop agent", "⌘Return / ⌘."], ["Attach selected code to draft", "⇧⌘A"], ["Open selected file in Neovim", "⇧⌘E"], ["Refresh changes and files", "⇧⌘R"], ["Save file now (also autosaves)", "⌘S"]]],
  ["Terminal", [["New tab / close tab with confirmation", "⌘T / ⌘W"], ["Previous / next terminal tab", "⇧⌘[ / ⇧⌘]"], ["Split right / down", "⌘D / ⇧⌘D"], ["Previous / next pane, or by direction", "⌘[ / ⌘], ⌥⌘ arrows"], ["Equalize panes", "⌃⌘="], ["Zoom pane / close pane", "⇧⌘Return / ⌘W"]]],
];

/** Shortcut text as keycaps: alternatives split on " / ", anything else kept as written. */
function Keys({ keys }: { keys: string }) {
  return <>{keys.split(" / ").map((part, i) => <span key={i}>{i > 0 && <span className={styles.keySeparator}> / </span>}<kbd>{part}</kbd></span>)}</>;
}

function Shortcuts() {
  return <>
    <Section footer="Octo reserves the listed Command shortcuts in workspace windows, including when a terminal is focused. Control, Option-only, Vim leader keys and Escape stay with the terminal; copy, paste, undo and text navigation stay native. ⌘Return and ⌘. act on chat only outside the terminal. Approval buttons require an explicit choice; use Tab and Shift-Tab to focus controls.">
      <Row icon={<Command size={16} />} title="Command palette" detail="Every workspace command, including project and thread management, agent choices and draft attachments. Type to filter, ↑ ↓ and Return to run, Escape to close.">
        <span className={styles.keys}><kbd>⇧⌘P</kbd></span>
      </Row>
    </Section>
    {SHORTCUT_GROUPS.map(([group, rows]) => (
      <section key={group} className={styles.formSection}>
        <h3>{group}</h3>
        <div className={styles.formGroup}><table className={styles.shortcuts}><tbody>{rows.map(([title, keys]) => (
          <tr key={title}><td>{title}</td><td className={styles.keys}><Keys keys={keys} /></td></tr>
        ))}</tbody></table></div>
      </section>
    ))}
  </>;
}

const NOTIFICATION_MODES: MenuSelectOption<NotificationMode>[] = [
  { value: "background", title: "When Octo is in the background" },
  { value: "always", title: "Always" },
  { value: "off", title: "Off" },
];

/** When to post macOS notifications for threads that finish, fail or wait on you. */
function Notifications() {
  const mode = useApp((s) => s.notifications);
  return (
    <Section title="Notifications">
      <Row title="Notify" detail="When a thread finishes, fails, needs approval or asks a question, never for the thread you are looking at. The Dock badge counts threads waiting on you.">
        <MenuSelect label="Notifications" value={mode} options={NOTIFICATION_MODES} onChange={(next) => run("store", "setNotifications", next)} />
      </Row>
    </Section>
  );
}

function Agents() {
  const data = useApp((s) => ({
    descriptors: s.descriptors, custom: s.codexExecutablePath, version: s.codexVersion, auth: s.claudeAuth, authError: s.claudeAuthError, checking: s.checkingClaudeAuth,
    codexRunning: s.archive.projects.some((p) => p.threads.some((t) => t.harness === "codex" && s.running.includes(t.id))),
    claudeRunning: s.archive.projects.some((p) => p.threads.some((t) => t.harness === "claude" && s.running.includes(t.id))),
  }));
  useEffect(() => { run("store", "refreshCodexVersion"); run("store", "refreshClaudeAuth"); }, []);
  const codex = data.descriptors.find((d) => d.id === "codex"), claude = data.descriptors.find((d) => d.id === "claude");
  const signIn = data.checking ? "Checking…" : data.auth ? (data.auth.loggedIn ? `Signed in${data.auth.method ? ` · ${data.auth.method}` : ""}` : "Signed out") : "Status unavailable";
  return <>
    <Notifications />
    <Section title="Agent harnesses">
      {data.descriptors.map((d) => (
        <Row key={d.id} icon={<ProviderIcon harness={d.id} size={16} />} title={harnessTitle(d.id)} detail={d.detail}>
          <Status ok={!!d.executable}>{d.executable ? "Detected" : "Not installed"}</Status>
        </Row>
      ))}
    </Section>
    <Section title="Codex" footer={data.codexRunning ? "Stop running Codex turns to change installations." : "The same installation supplies the model list and runs your turns. Changing it refreshes models; saved conversations remain."}>
      <Row title={data.custom ? "Custom executable" : "Automatic"} detail={data.custom ? undefined : "The Codex desktop app first, then PATH."}>
        <BorderedButton small disabled={data.codexRunning || !data.custom} onClick={() => run("store", "setCodexExecutable", undefined)}>Use Automatic</BorderedButton>
        <BorderedButton small disabled={data.codexRunning} onClick={() => run("store", "chooseCodexExecutable")}>Choose…</BorderedButton>
      </Row>
      <div className={styles.pathRow}>
        <code className={styles.path}>{data.custom ?? codex?.executable ?? "Not found"}</code>
        {data.version && <small>{data.version}</small>}
      </div>
    </Section>
    <Section title="Claude" footer={<>
      {data.claudeRunning ? "Stop Claude turns before signing in again. " : "Sign-in opens the installed Claude CLI’s browser flow; the CLI stores and refreshes its credentials. "}
      <button type="button" className={styles.link} onClick={() => run("app", "openExternal", "https://code.claude.com/docs/en/authentication")}>Authentication guide<ArrowUpRight size={11} /></button>
    </>}>
      <Row title="CLI sign-in" detail={data.authError}>
        <Status ok={!!data.auth?.loggedIn}>{signIn}</Status>
      </Row>
      <div className={styles.pathRow}>
        <code className={styles.path}>{claude?.executable ?? "Claude CLI not found"}</code>
      </div>
      <div className={styles.rowActions}>
        <BorderedButton small disabled={data.checking} onClick={() => run("store", "refreshClaudeAuth")}><RefreshCw size={12} />Refresh</BorderedButton>
        <BorderedButton small disabled={!claude?.executable || data.claudeRunning} onClick={() => { useUI.setState({ settings: null }); run("terminal", "openCLISetup", "claudeLogin"); }}>Sign In with CLI…</BorderedButton>
      </div>
    </Section>
    <Section title="Integrations and environment">
      <Row title="CLI-owned integrations" detail="Configure and authenticate MCP servers and other integrations with the CLI itself, including in Octo’s terminal, using the executable shown above and the same project. Octo copies no credentials or MCP settings, and inherits its launch environment, so shell-only variables may differ." />
      <Row title="Troubleshooting" detail="Missing tools, service connection failures, macOS permissions, app authorization and unsupported forms are separate issues. Follow the owning CLI’s setup or login workflow; app approval does not repair a transport or OS permission failure." />
      <Row title="Local workspace" detail="Uses your installed CLI authentication and Neovim configuration. Terminal tabs survive navigation but not app exit." />
    </Section>
  </>;
}
