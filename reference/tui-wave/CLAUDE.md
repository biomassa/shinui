# CLAUDE.md

This file gives guidance to Claude Code (claude.ai/code) for work in this repository.

## Project

A keyboard-driven TUI (terminal) audio editor for Linux and macOS, written in Rust, with
multichannel support (30+ channels). It drives three process backends through one browser: CDP and
Praat are external programs that the user installs, and Airwindows is compiled into the binary. The implementation plan (stack choice, architecture,
phases) is in the commit history. The Phase 0-6 commits on `master` explain each module.

Detailed subsystem notes are in nested CLAUDE.md files, which load when you work under that
directory: `src/audio` (engine, fold-down, streamed playback), `src/ui` (waveform rendering, theme,
sliders, dialogs, previews), `src/model` (multichannel, RF64/streamed files, formats, head/tail
marks), `src/model/cdp` (chains, envelope bank, grouping), `src/model/praat` (photo input, script
rewriting), `src/commands` (DC offset, high-pass, auto-trim), `src/airwindows` and
`crates/airwindows-sys`, `.github` (packaging).

## Commands

- Test all: `cargo test`. This is a **workspace**. `default-members` includes both `tui-wave` and
  `crates/airwindows-sys`. Without it, the tests of the sys crate (including the whole-catalog
  Airwindows smoke test) do not run, and nothing tells you.

There is no lint command other than the warnings from `cargo build`. A new `dead_code` warning means
something is unused. Do not suppress it.

**You need a C++ toolchain.** `crates/airwindows-sys` compiles ~1040 translation units of vendored
Airwindows. The first build takes minutes. After that the archive is cached, and Rust edits do not
rebuild it. `crates/airwindows-sys/CLAUDE.md` explains why it is a separate crate.

### Manual verification

Unit tests cannot cover some TUI and audio behavior: resize during playback, terminal emulator
quirks, real audio hardware. `MANUAL_TESTING.md` has the checklist. Do it again before you tag a
release. For automated end-to-end checks, run the compiled binary through a real pty with a virtual
terminal (the `pyte` Python package). Do not use `cargo run` for this: recompilation prints warnings
into the raw-mode terminal and corrupts the captured output. Crossterm mouse events use the X10
protocol by default (`ESC [ M <Cb+32> <Cx+33> <Cy+33>`). If you forget the `+32` on the button byte,
you send a NUL and the event is dropped without an error.

## Architecture

There are three layers with a strict one-way dependency. Keep this when you add features:

Layers: `src/model` (pure logic), `src/commands` (`Command` impls), `src/audio`, `src/ui`. The
backend runners are `src/cdp`, `src/praat` and `src/airwindows`; the C++ boundary is the separate
crate `crates/airwindows-sys`.

`src/model` must never depend on ratatui, cpal, or crossterm. This keeps the editing and undo logic
testable without a terminal or an audio device. It is also why CDP, Praat and Airwindows could be
added as new `Command` impls without UI changes.

All three backends share one catalog, one `ProcessDef`, one browser and one splice `Command`. They
differ only where a definition becomes something to execute. `ProcessDef::backend()` derives the
backend from `category`, so the two cannot disagree. The enums are exhaustive, so the compiler lists
every place a fourth backend must handle.

There is a fourth backend, `Backend::Native` (`model/cdp/native.rs`): the Mixer and Crossfade that
join the parallel branches of a chain. It is not in the browser, because a combiner is useless
outside a chain. You reach it from "Branch out" in the chain editor. See the ExtProcess chains
section.

### Document model (`model/document.rs`)

Audio is stored as deinterleaved `Vec<Vec<f32>>` (one Vec per channel), normalized to [-1.0, 1.0]
for all source bit depths, behind `Channels`, a copy-on-write `Arc` that derefs to the `Vec`. Reads
are unchanged; mutable access copies only while the audio engine shares the samples. **Or**, for a
file too large to hold in memory, it is on disk behind
`Document.stream` and `channels` is empty (see "Large files" below). `Document` also holds
`selection`, `cursor`, `dirty`, `markers` (cue points), and `bext` (preserved BWF metadata bytes).
`slice`, `remove_range` and `insert_range` are the only mutation primitives. Cut, paste and delete
are built from them. `remove_range` and `insert_range` also move `markers`, so markers stay on the
same audio across edits.

### Command pattern (`model/command.rs`, `model/history.rs`)

`Command` is a trait object (`Box<dyn Command>`), not an enum. A new operation (including a
CDP-process wrapper) is then a new file, with no edits to `History` or the UI. Each command stores
what it needs to undo itself (e.g. `RemoveRangeCommand` stores the removed samples).
`History::apply` executes the command, pushes it on the undo stack, and clears redo. `Cut` and
`Delete` share `RemoveRangeCommand` with different labels. Cut also puts the removed slice into
`Clipboard` before it applies. `Clipboard` is outside `Document`, so paste can target a different
open document.

History is **per document**. `App` holds a `Vec<History>` with the same indices as `documents`,
because each command stores sample data from its own document. Replaying it on a different buffer
would corrupt that buffer. Marker, Save As and playback actions cannot be undone. Length-changing
commands that touch markers (Cut/Delete/Trim/Resample) snapshot the markers for exact undo.

### UI event loop and dispatch (`ui/app.rs`)

`App::run` does: `terminal.draw()` → poll for one event (16ms budget, ~60fps) → handle it →
`sync_playhead_from_audio()` → repeat. Key handling has a strict order: the quit confirmation modal
takes everything first, then an open menu takes navigation keys, then Alt+mnemonic/F10 opens a
menu, then everything else goes to `keymap::map_key`.

`ui::keymap::Action` is the single dispatch type. Every menu entry (`ui/menu.rs`), toolbar button
(`ui/toolbar.rs`) and keyboard shortcut resolves to an `Action` and goes through
`App::handle_action`. So "what Cut does" is defined in one place. `MenuBar` and `Toolbar` are custom
widgets (ratatui has no menu widget). They record their rendered `Rect`s each frame for mouse
hit-testing.

**Focus and the modal command panel.** `App::focus()` returns `Focus { Waveform, Files, Buffers }`,
derived from the `.focused` flags of the panels. It is the single source for: which command set the
toolbar shows, the accent color on the active panel (peach `theme::FOCUS`, including the waveform
title and border), and which contextual keys apply. The toolbar is **modal**: it holds three command
sets and shows the one for the current focus. Most actions in `handle_action` work with any focus,
so a toolbar click always works. The *contextual keys* are resolved in the panel branches of
`handle_key`, before the global keymap:
- `^o` opens a directory only when Files has focus (with waveform focus it is Fade Out).
- `^s`/`^w`/`^r`/`^a`/`^l` are Save/Close/Rename/SaveAll/Reload only when Buffers has focus, so
  `^r`/`^a`/`^l` do not clash with the global Reverse/SelectAll/SaveAll.

Reload (`App::reload_buffer_from_disk`) reads the file of the active document again: samples,
markers, bext, bit depth. It clears the undo history, because the old commands store sample data
from before the reload and would corrupt the new buffer. On a buffer that was never saved it does
nothing (there is no path). If the buffer is dirty, it asks first, with the same `Confirm` modal as
quit and close-dirty-buffer. The Files panel knows directories (`file_panel::EntryKind`
Parent/Dir/File): Enter goes into a directory or `..`, or opens a `.wav`. Quit, close-dirty-buffer
and reload-dirty-buffer share one `Confirm` modal.

### Keybindings

`ui/keymap.rs` is the single source of truth. `ui/menu.rs` and `ui/toolbar.rs` must show shortcut
text that matches it exactly (toolbar buttons render as `[Label:Shortcut]`). This app does not use
Audacity's Ctrl+1/Ctrl+3 zoom. It uses arrow keys only, which suits a terminal where mouse and menu
access are not reliable: Left/Right move the cursor, Shift+Left/Right extend the selection, Up/Down
zoom horizontally, Shift+Up/Down zoom vertically.

**Fine stepping is a toggle with no modifier.** Backtick (`` ` ``) flips `App.fine_mode` (also in
the View menu, the OPTS toolbar group, and a "Fine: on" status indicator). While it is on,
Left/Right and Shift+Left/Right step ~1/8 of a column instead of a whole column
(`step = (column_step / 8).max(1)`). It gets down to one sample only when you zoom in far enough
that an eighth of a column rounds to one.

This avoids Ctrl/Alt+arrow, because terminals and desktops take **every** double-modifier+arrow
combination before the app sees it: kitty binds Ctrl+Shift+Left/Right to previous/next tab,
Alt+Shift often switches keyboard layout, and Ctrl+Alt+arrow often switches workspace. A plain key
avoids all of them. (`ui/terminal.rs` still pushes the kitty keyboard-protocol
`DISAMBIGUATE_ESCAPE_CODES` flag when supported. That is unrelated; it keeps modified keys from
being decoded as text.)

All of the above is the **waveform** keymap. In a process params dialog the arrows do different
things: Left/Right move the slider of the focused parameter, and Up/Down move between fields. See
"Parameter sliders" below.

Only global `Action`s are configurable (`Config.keybindings`). Keys inside dialogs are hardcoded in
`handle_dialog_key`. An open dialog takes keys first, so a dialog key can reuse a global key.

## Markers (`model/document.rs`, `model/bwf.rs`, marker UI in `ui/app.rs`)

Timeline markers are `Marker { position, label }` on `Document`. They are saved as WAV `cue ` points
plus `adtl`/`labl` labels, which Audacity and Sound Forge can read. `hound` cannot read or write
those chunks, so `bwf.rs` walks the RIFF chunk list to read them, and on save *appends* the extra
chunks after the `fmt ` and `data` chunks from `hound` (and patches the top-level RIFF size). A
`bext` (broadcast metadata) chunk is read and written back unchanged. Keys: `m` inserts (named
"Marker N"), `M` deletes the nearest, `[`/`]` jump. With the mouse, drag a marker line to move it,
and double-click its label to rename it.

## Deferred

Deferred work is recorded where the work is: `CDP-Release8-TODO.md` for catalog expansion, and `docs/praat-excluded-scripts.md` for Praat
scripts that are excluded and why (notably the 28 with free-text parameters, which need a text field
the params dialog does not have).

Two known gaps are recorded only here:
- **Mix to Mono still grows a row per channel** and runs off the screen past about twenty channels.
  Mix Multichannel to Stereo scrolls.
- **Airwindows is mono/stereo only**, so a 30+ channel take must go through File ▸ Export Channels
  first. This is upstream's design, not a limit of the integration.
