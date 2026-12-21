# Octo

A macOS workspace for coding agents: projects and nested chat threads on the left, conversation and code review together, and a persistent terminal workspace for each project.

![Octo with a Codex conversation beside its uncommitted changes, and one diff line attached to the next message](docs/images/chat-and-review.png)

| | |
| --- | --- |
| ![The project terminal split into two panes: git history on the left, the project's CLI output on the right](docs/images/terminal.png) | ![The Catppuccin Latte theme, with the agent's commands expanded beside the diff](docs/images/light-theme.png) |
| Each project gets a tiled terminal whose shells keep running while hidden. | Light and dark themes; the agent's reasoning and commands stay one click away. |

**Status:** in development, not a production release. Octo is built with Electron.

## Run

Requires macOS, Node 24 or newer, and [pnpm](https://pnpm.io/installation) (for example `brew install pnpm`). Any recent pnpm switches to the version pinned in `package.json`.

```sh
gh repo clone NikkoSanchez/octo
cd octo
make setup     # pnpm install, including the Electron runtime
make test      # unit tests (Vitest)
make build     # typecheck and production build
make smoke     # launches the built app with Playwright against a throwaway data folder
```

**Using Octo:** `make install` builds the release app and puts it in `~/Applications/Octo.app`. If it is running, nothing is interrupted: the new version replaces it once you quit.

**Changing the code:** `make run` builds and opens **Octo Dev** (`build/Octo Dev.app`), a separate copy with its own name, bundle ID (`dev.octo.app.dev`) and chats (`~/Library/Application Support/Octo Dev`). `pnpm dev` runs the same development identity with hot reload.

## Use

The sidebar shows Chats and Projects. Chips under the search field switch to one list across every project: **Needs you** (threads waiting on an approval or a question, or with an unread failure), **Working**, and **Recent** (up to 40 conversations, newest first). Each list puts threads waiting on you first. A row says when its thread needs approval, asked a question, failed or was stopped, and shows the line counts of the latest turn that changed files. A running thread's glyph carries an arc that grows and shrinks as it turns. Create a chat with **+** or ⌘N, or add a Git repository with the Projects **+** or ⇧⌘O. Threads support pinning, renaming and removal through their context menus. Until its first message, a new conversation can change projects from the picker under its heading, or move into Chats (No project); its draft text, images and files go with it, while code selections and browser captures belong to their checkout and must be removed first. Lists start with five threads; Show more adds ten, and selected or working threads stay listed.

Write in the composer and press Return to send, or Shift–Return for a new line. Markdown lists continue on Shift–Return and indent with Tab / Shift–Tab. IME composition does not send. Draft text stays with its thread for this app session. Attach files with **+** (several at once) or by dropping them on the chat, and paste an image to attach a screenshot. Images (up to four) show previews; text files up to 256 KB are sent with their contents (up to 1 MB per message), and other files, or larger text, are sent by path for the agent to read from disk under its own permissions. Up to ten files per message, each up to 512 MB; folders, duplicates and items that aren't files on disk are explained rather than attached. Attachments and code and browser captures stay in the draft until an explicit Send. Type `/` for commands advertised by the selected provider; selection inserts a command without sending it.

Choose the provider, model and supported reasoning effort through the agent menu, and permissions beside it. Full access requires confirmation. Provider changes on conversations with history start a new thread. Install and authenticate the CLIs separately; Settings → Agents shows executable discovery and supports choosing a Codex installation. Provider approvals and forms require explicit replies. An approval shows the command or files, the folder and the agent's reason where the provider reports them. Declining can include a reply telling the agent what to do instead (Return declines, ⌘Return allows once while the reply field has focus). Settings → Agents → Notify chooses when macOS notifications are posted for threads that finish, fail or wait on you: while Octo is in the background (the default), always, or never. The Dock icon counts threads waiting on you. Unsupported controls and missing metrics remain unavailable.

While the agent works, sending queues a follow-up (up to 20). Codex offers Steer now. Stop or a failed turn pauses delivery; Send queued resumes it. Drafts, queued messages and pending decisions are local to the running session.

Commands an agent leaves running (a dev server, a watcher, a background subagent) appear under **Background** at the top of the composer, and as a count on the thread's sidebar row. Each shows what it is, how long it has run and, where the CLI reports them, its PID, CPU and memory. **Output** shows what the command wrote, and **Stop** stops it through the CLI. These come from each CLI's own background-task support, so they run inside its process and quitting Octo ends them. Deleting the thread or removing its project waits until you stop them. Stopping a Claude turn leaves its background work running. When Claude's background work finishes, Claude reports it in a turn of its own, which the transcript marks as started by the agent.

Each run of agent work folds into one line, such as "Read 2 files, edited 3 files and ran 1 command". Opened, it lists every step with what came of it: line counts for edits, exit codes and durations for commands, and output for failures and commands. An edited file links to its diff, and **Hide successful** keeps only failures, edits and running steps. When the provider publishes a plan, it sits above the composer while the turn runs and stays folded in the transcript afterwards. In a Git checkout, a turn that changed files ends with a card listing them; **Review turn** opens that turn's own diff. Empty conversations show the checkout (branch, uncommitted files, last commit), recent threads in the project, and which agents are installed and signed in.

The transcript follows new output while you are near its bottom. Hover a prompt or a turn's final reply to copy it. Scroll up to read, then use Scroll to end to resume following. In long threads that pill also steps between prompts and shows which one you are in (hover the count to preview the prompt), ⌥⌘↑ and ⌥⌘↓ move between prompts, and a rail beside the transcript marks every turn, with turns that edited files in green and failed turns in red. ⌘K searches chats in the sidebar (or the palette when it's hidden), ⇧⌘K switches projects, ⌘F finds messages in the current thread, and ⇧⌘P opens the command palette. ⌘B toggles the sidebar, ⌥⌘B toggles the project review panel, ⌘1 focuses the composer, and ⌘. stops the current agent. Hold ⌘ to show shortcut hints. Settings (⌘,) has Appearance (themes), Keyboard and Agents. Narrow windows use a sidebar overlay.

Use ⌘2 for Changes, ⌘3 for Files, ⌘P to open a checkout file, and ⌘5 for the browser. Changes compares **Uncommitted** work (the default), the **Last turn** (what the latest turn in this checkout changed, from Git trees recorded before and after it) or the **Branch** (from where it left the main branch to the working tree). Last turn and Branch are read-only. Uncommitted supports split or stacked diffs, file and hunk staging, safe discard, explicit commits, and generated commit-message drafts. Hover a code line and use **+**, or select lines, to attach source context to the composer. Files open in retained Pierre editor sessions with undo, debounced atomic saves and ⌘S. The wrap button beside a diff or file soft-wraps long lines in both views. An outside change preserves your draft and blocks saving until you explicitly reload.

⌘J opens the project's terminal workspace. Tabs and split panes retain their shells, scrollback and terminal state while hidden; drawing pauses without stopping output. Open in → Neovim runs your installed `nvim` with its own configuration (LazyVim or anything else) and reuses its running socket. Exiting Neovim returns to a login shell. Settings → Agents can open a dedicated Claude CLI sign-in terminal. See [terminal configuration](docs/TERMINAL.md) for the supported Ghostty settings.

Browser panels retain pages while hidden. Use the address bar, device/appearance controls, screenshots or the element/region picker. Captures attach to the draft as untrusted page context and require an explicit Send. Private tabs use an in-memory session. Pages are denied camera, microphone and other device permissions. Native browser pages yield app shortcuts to Octo; browser views hide while dialogs are open.

The titlebar groups terminal and review controls in a capsule. With review closed, wide project workspaces show the floating Open in / branch / Changes card beside the chat; in narrower windows, Project actions in the capsule docks that card under the capsule and keeps it open until toggled off, with the chat column moved aside to make room. Opening the review panel hides it until the panel closes. Changes is a full-height card aligned with the sidebar, with file groups above the diff and the commit composer below it. More Git actions offers stage/unstage all, stashes, pull, fetch and discard; Create PR uses the GitHub CLI. Account usage limits in the sidebar footer shows provider-reported values when available, and its Usage Dashboard summarizes local CLI token logs. Unknown limits remain unavailable. Closing the macOS window hides it and keeps sessions alive; Quit flushes editor drafts and asks what to do if a conflicting file cannot be saved.

Provider protocols are covered by automated fixtures without paid calls. Live provider authentication, remote push and pull-request operations, assistive technology, multiple displays and long-running daily use still need your own evaluation.

## Layout

| Location | Responsibility |
| --- | --- |
| `apps/desktop/src/main` | Main process: window, identity, app state owner, processes |
| `apps/desktop/src/preload` | The narrow typed bridge exposed to the renderer |
| `apps/desktop/src/renderer` | React UI |
| `apps/desktop/src/shared` | IPC contract and identity shared by main, preload and renderer |
| `packages/core` | Domain model, archive codec, review/capture types, Markdown, themes, search, split layout; `@octo/core/node` adds storage, checkout file access and subprocesses |
| `packages/agents` | Provider adapters (Codex, Claude) |
| `packages/git` | Git status, snapshots and actions |

Start with [architecture](docs/ARCHITECTURE.md). Agent contributors should read [AGENTS.md](AGENTS.md).

## Local data

Each Mac has its own workspace at `~/Library/Application Support/Octo/workspace.json`, in schema-v1 JSON. A folder Octo owns carries an `.octo` marker; if an unmarked `…/Octo` already exists, Octo explains and quits rather than write into it. The folder is owner-only (`0700`), the archive owner-only (`0600`), written atomically, and excluded from Time Machine. Storage inside a Git checkout is refused. A corrupt or newer-version archive is preserved and saving is disabled for that launch. For development, `OCTO_WORKSPACE_PATH` selects an isolated archive and `OCTO_USER_DATA` an isolated data folder.

## License

MIT. Third-party software keeps its own license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
