# Terminal configuration

Octo uses the official libghostty-vt emulation core, built to WebAssembly, through its own browser adapter and a Canvas 2D renderer. It does not launch the Ghostty application or use its Metal renderer. Fonts, selection and rendering can differ from the Ghostty app.

## User settings

At startup, main reads `config` and `config.ghostty` from `$XDG_CONFIG_HOME/ghostty` (or `~/.config/ghostty`), then `~/Library/Application Support/com.mitchellh.ghostty`. Later values win. `config-file` follows relative or absolute includes, optional `?` includes, and a bounded include depth. Restart Octo after changing these files.

Supported settings:

| Setting | Behavior |
| --- | --- |
| `font-family`, `font-size` | Applies to Canvas text and measurement; the symbols-only Nerd Font is bundled as fallback. |
| `theme` | Matches names in Octo's theme catalog, including `light:name,dark:name`; an unmatched name uses the app theme. Custom Ghostty theme files and color overrides are not loaded. |
| `unfocused-split-opacity`, `unfocused-split-fill`, `split-divider-color` | Applies to inactive panes and split dividers. |
| `keybind` | Basic single-chord modifiers and supported workspace/clipboard actions; `clear` resets the imported list. |

Supported key actions include new/close tab, next/previous or numbered tab, new/focus/resize/equalize split, toggle split zoom, copy, paste and select all. App commands take precedence. Global, chained and prefixed Ghostty bindings and other Ghostty settings are ignored. The adapter handles terminal keyboard/mouse encoding, IME, scrollback, selection, links and bracketed paste; it is not the full native Ghostty application.

## Ownership and retention

One terminal workspace belongs to each project, with generic tabs and split panes. Hiding a workspace, tab or pane leaves its process and VT state mounted. Only drawing pauses. Resizing propagates measured columns and rows to the PTY. Closing a busy terminal asks before stopping its processes. Quit shuts down all terminals; live PTYs and scrollback are not restored after relaunch.

Open in Neovim uses the installed Neovim and its normal configuration (LazyVim or otherwise), with a private socket for reuse. It starts once the pane has its measured size. No editor distribution is bundled. Claude sign-in uses its actual CLI in a dedicated terminal and requires the user's interaction.

## Upstream maintenance

libghostty-vt release: `vt-1.0.2` (revision `573c4a21e02311ae87844af26b6a7a179f82858e`), recorded in `native/libghostty-vt/VERSION`.

`scripts/build-libghostty-wasm.sh` builds `ghostty-vt.wasm` from that Ghostty revision and `ghostty-write-pty.wasm` from `scripts/ghostty-write-pty.zig`. It downloads Zig into `~/.cache/octo`, checking the archive against a pinned SHA-256, and clones Ghostty there. The build is reproducible: it matches the checked-in `ghostty-vt.wasm` byte for byte. Building or testing Octo does not rebuild or change the pin.

`native/libghostty-vt/provenance.json` records the release, artifact hashes and the copied C headers. The TypeScript adapter was derived from T3 Code and is maintained in Octo; it does not track T3. Licenses ship in `THIRD_PARTY_NOTICES.md`.

To update libghostty-vt: pick a Ghostty `vt-*` release tag, set `VERSION` to its revision and the script's `GHOSTTY_VT_VERSION` to its version, copy that revision's `include/` headers, rebuild, adapt the adapter to any C ABI changes, then record provenance, regenerate notices and verify the ABI test, keyboard encoding and native shell/editor workflows (`pnpm test`, `pnpm smoke`).
