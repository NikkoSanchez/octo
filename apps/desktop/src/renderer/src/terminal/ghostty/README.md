# Ghostty terminal adapter

Octo's browser adapter for the official `libghostty-vt` C ABI, built to WebAssembly. It is
intentionally not an xterm compatibility layer. Settings, ownership and the rebuild path are
documented in [`docs/TERMINAL.md`](../../../../../../../../docs/TERMINAL.md).

- `runtime.ts` owns the singleton WebAssembly instance and runtime ABI layouts.
- `core.ts` owns per-terminal Ghostty handles and translates the C ABI into render snapshots.
- `renderer.ts` batches backgrounds and style runs into a Canvas 2D frame.
- `surface.ts` owns browser input, IME, selection, scrolling, sizing, links, and cursor blinking.
- `keyCodes.ts` and `keyMatching.ts` map DOM keyboard events to Ghostty keys across layouts.
- `fonts/` holds the symbols-only Nerd Font (MIT) the surface registers lazily, so prompt glyphs
  render without a locally installed Nerd Font.
- `vendor/` holds only build artifacts from `scripts/build-libghostty-wasm.sh`:
  `ghostty-vt.wasm` (libghostty-vt at the revision in `native/libghostty-vt/VERSION`) and
  `ghostty-write-pty.wasm`, a tiny trampoline built from `scripts/ghostty-write-pty.zig` that
  forwards terminal-generated PTY replies to the `octo_write_pty` host import. The wasm embeds
  the pinned revision in its build info and the ABI test checks it against `VERSION`.

Keep browser behavior here and terminal transport in `components/terminal`. Do not add React
state to the render loop. Both WASM artifacts are ordinary read-only assets, not executables.

The adapter was derived from T3 Code (MIT; see `LICENSE.t3`) and is maintained in Octo.
