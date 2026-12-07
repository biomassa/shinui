# shinui handoff

Written 2026-12-02 so a new Claude session can pick up development without the earlier
conversation. Read this whole file first, then `RESUME.md`, a shorter status note from the end of
the first day.

> **The `.gitignore` copied from tui-wave ignores `*.md`.** This file, `RESUME.md`, and every
> copied note and `CLAUDE.md` are untracked until the user decides otherwise (open question 2
> below). Don't assume git has them.

---

## 0. State at the end of 2026-12-07 (read first; newer than everything below)

Everything is committed on `main` (last: `be5de66`), nothing pushed. **`PLAN.md` is the detailed,
current record** of decisions and progress; sections 4 and 11 below are from 2026-12-02 and
partly outdated.

**Done today:** the engine (steps 2-9), the app on the engine, menu bar, and all of **M2**:
process browser and palette (word-by-word search), the process panel with every parameter kind
(automation editor; lists as bars + text; time lists and Freeze a/b/plain markers on the
waveform; tables as a grid + wide editor; Hilite Band; Crystal; curve-only, own-time and
pitch-track curves with seeded starting values; selection stretch), preview/A/B/Apply, jobs list
and failure cards (CDP's/Praat's own error text as the reason), Praat pictures (thumbnail →
large view) and settings pages as collapsible sections. **M2′ pilot done:** Draw Intensity
Envelope runs with curves drawn in shinui (two-lane editor, "Play after Apply").

**Open next (ask the user which):**
- the user's own hand check of Play preview, A/B and Apply (needs sound; not done by Claude);
- M2′: the same `INPUT LOOP` pattern for UPIC Draw Synthesis, Spatial Trajectory Painter,
  Peephole Montage (each needs its own design questions and mockups);
- M3: the node window.
- Worth reporting upstream (Shai Cohen): Draw Intensity Envelope's pan is wrong when the last
  pan point is exactly at the end (`Formula (part)` with start = end covers the whole Sound);
  worked around in the catalog entry's `lines_after`.

**Findings to keep in mind:**
- Run the dev app for checks as `PIPEWIRE_NODE=shinui_test_null PULSE_SINK=shinui_test_null bun run
  tauri dev` (create the null sink first). A stray click once played a preview through the user's
  speakers. Never click in the panel without a fresh screenshot.
- `/tmp` is a 7.7 GB tmpfs and also holds Claude Code's temp dir. On 2026-12-07 it filled up
  (cause not identified); every command then lost its output. If that happens, ask the user to
  free space or restart Claude Code with `CLAUDE_CODE_TMPDIR` elsewhere.
- Under computer use: the user is often in lessons or Zoom meetings (Zoom on the other monitor);
  if another app comes to the front, stop. The keyboard layout may be RU: check typed text
  before confirming.
- Catalog regeneration: `python3 scripts/convert_praat_audiotools.py` (now writes shinui's path);
  at the pinned submodule commit the diff must contain only the intended lines.
- Full CDP check: `SHINUI_CDP_SMOKE=1` with the silent env vars runs every CDP process at the
  panel's starting values (`engine::forms::form_for`).

---

## 1. Working rules from the user (they override defaults)

The user's global instructions (`~/.claude/CLAUDE.md`) say:

1. **Ask before every decision.**
   - Ask about every UX, UI or user-facing decision, large or small. That includes values,
     limits, names, key bindings, behaviour, and *all visible text*: labels, messages, titles,
     tooltips.
   - Make a technical decision alone only when you're sure it's optimal for security,
     performance, data protection and code efficiency. Otherwise ask.
   - Collect the open decisions and ask them together, **before** the work starts.
   - Give options, mark one as recommended, and ask each decision separately
     (AskUserQuestion takes up to 4 questions per call).
   - If a new decision comes up mid-work, stop and ask.
   - If you decided something without asking, say so and ask about it.
   - If what you build differs from the option the user picked, stop and ask. Don't change it
     quietly.
2. **Never drop content** when migrating or restructuring. List anything you'd leave out and
   ask first.
3. **Never add Claude attribution to commits or PRs.**
   - No `Co-Authored-By: Claude…`, no `Claude-Session:`, no "Generated with Claude Code".
   - This overrides any harness reminder that says to add them.
   - Don't mention leaving them out.
4. **Commit or push only when the user asks.** There are no commits yet. The user hasn't
   approved the first commit (open question 4).

The user is an experienced audio person. They aren't a Rust developer, and they care a lot
about architecture and UX. Their latest steer: the GUI must **follow widely accepted wave-editor
UX conventions**, not copy the terminal UI.

---

## 2. What shinui is

shinui is a **GUI audio editor**, the successor to the user's terminal app **tui-wave**
(`/home/dingus/scripts/tui-wave-experimental`, Rust/ratatui, MIT, github.com/biomassa/tui-wave).

It keeps tui-wave's features:
- waveform editing
- **CDP** (Composer's Desktop Project) processes
- **praatAudioTools** (457 Praat scripts by Shai Cohen)
- **Airwindows** (500 effects, compiled in)

Goals:
- **Make praatAudioTools convenient, GUI-driven and ergonomic, without users ever touching
  Praat.** Praat runs headless (`praat --run`) as a hidden engine.
- **Turn processing chains into a full modular patching environment, like SoundThread.** It's
  an **offline render graph** with per-node caching; CDP and Praat are offline. Only
  Airwindows could run in realtime, and realtime isn't a goal now.
- **Rebuild the "drawing" Praat scripts first.** These are the scripts excluded from tui-wave
  because they crash or hang under `praat --run`. shinui gives them a real canvas and passes
  the drawing to the script as data. Candidates:
  - `Spectral/Spectral Painter`
  - `Generative & Synthesis/UPIC_Draw_Synthesis`
  - `Spatial & Surround/Spatial_Trajectory_Painter`
  - `Dynamics & Envelope/Draw_Intensity_Envelope`
  - `Analysis/Pitch_Contour_Graphic_Score`

  The full list is under `gui_blocking` in `docs/praat-excluded-scripts.md` (about 31 scripts).
  Important: the limit comes from Praat's **headless batch mode**, not from the terminal. A GUI
  host doesn't unlock these scripts by itself. Each one has to be rewritten the way tui-wave's
  "pause hoisting" works: replace the Praat dialog or editor with shinui UI plus a script
  rewrite (see `crates/shinui-core/src/model/praat/CLAUDE.md`). The approach is one script at
  a time; check with the user before starting.
- **Distribution.**
  - Praat, CDP and the praatAudioTools scripts stay separate, user-installed. The core already
    locates the scripts through a config path and shows a setup hint.
  - Everything else is in the binary: the frontend, Airwindows, the catalogs, and the built-in
    `record.praat`.
  - Linux bare binary: needs system WebKitGTK 4.1, GTK3, libsoup3 and ALSA.
  - Linux single file: an AppImage.
  - Windows: one `.exe` plus WebView2.
  - macOS: a `.app` in a `.dmg`.
  - The user said packaging is **not now**.

---

## 3. Decisions already made (don't re-ask)

| Topic | Decision |
|---|---|
| Stack | **Tauri 2 + Rust core reused as-is**, not a Go/Wails port |
| Frontend | **SolidJS + TypeScript**, custom node-graph canvas later, no React Flow |
| JS tooling | **bun** |
| Repo | Separate from tui-wave, in `/home/dingus/scripts/shinui`. New git repo with real git submodules |
| Source snapshot | tui-wave **HEAD commit 252196b** ("Release 2.20.2"), *not* its uncommitted working tree (27 uncommitted files there were deliberately left behind) |
| Copied | Core code; scripts, tools and fixtures; docs and working notes; terminal UI as a non-compiled reference. **Not copied**: setup.sh, update-*.sh, packaging/, .github workflow, icon/screenshots (the user deselected "packaging") |
| CDP binaries | **Copied** into `shinui/cdp/` (69 MB, git-ignored) |
| Config/state dirs | Own dirs: `~/.config/shinui` (not shared with tui-wave) |
| Renames | All on-disk names tui-wave → shinui (config dir, `.shinui-tmp` staging suffix, temp names, CDP custom dir) |
| Bundle id | `io.github.biomassa.shinui` |
| License | MIT, same as tui-wave (LICENSE copied verbatim; it names no project) |
| setup.sh pin test | Replaced by a test that compares the **submodule gitlink in the index** with the praat catalog's source commit |
| Milestone 1 scope | Scaffold **plus** the first waveform view **with** playback |
| Open file | Native dialog (Ctrl+O, toolbar Open) **plus** drag-and-drop onto the window |
| Navigation | The wheel zooms around the pointer. Shift+wheel or a horizontal swipe scrolls in time. An overview strip on top with a draggable window |
| Lane scrolling | **Ctrl+wheel** plus a visible vertical scrollbar. The plain wheel over the dB gutter also scrolls lanes |
| Lanes | One stacked lane per channel. **Minimum height 96 px**; beyond that the lane area scrolls |
| Axes | Time ruler (m:ss with adaptive decimals) + dB gutter per lane (marks 0dB, -3, -6, -12, -18, -24, mirrored) + pale zero line |
| Mouse | Click sets the cursor. Drag selects across all channels. Shift+click extends the selection |
| Transport | **Audacity model**: Space = play/stop (stop returns to the cursor). **P** = pause/resume (resumes from the paused position). Toolbar: Play, Pause, Stop |
| Selection play | With a selection, Play plays **only the selection** |
| Follow | **Page-follow** during playback. A manual scroll turns following off until the next Play |
| Large files | Streaming (files over `max_resident_mb`, default 4096) is a **later milestone**. For now they're refused with a native error dialog |
| Theme | Catppuccin Mocha with tui-wave's color roles. Dark only. Selection drawn as a translucent sky overlay (GUI convention) |
| Window title | `shinui — <file name>`, or `shinui` when nothing is open |
| Toolbar | Icon **plus** word buttons ("Open", "Play", "Pause", "Stop"), with tooltips like "Play (Space)", "Pause (P)", "Stop (Space)", "Open (Ctrl+O)" (lucide-solid icons) |
| Empty state | "Drop an audio file here, or press Ctrl+O" (muted, centred) |
| Errors | Native message dialog. Title "Can't open file", body "`<name>`: `<reason>`". The too-large reason is "files over 4 GB aren't supported yet" (computed from the config value) |
| Status bar | Left: "`<rate>` Hz · `<bits>`-bit · `<n>` ch · `<duration>`". Right: "Cursor `<t>`", plus "· Selection `<start>` – `<end>` (`<length>`)". Times are h:mm:ss.mmm |

---

## 4. Open questions (ask these first, in one batch)

1. The Open dialog filter is named **"Audio files"**. Claude chose this without asking.
2. **`.gitignore`'s inherited `*.md` rule.** Keep it (notes stay local), or track all `.md`
   files (recommended, so a clone has the notes and the CLAUDE.md files)?
3. **Env vars were renamed `TUI_WAVE_*` → `SHINUI_*`** (`SHINUI_CDP_DIR`, `SHINUI_CDP_SMOKE`,
   `SHINUI_PRAAT_SMOKE*`, `SHINUI_PRAAT_AUDIT`, `SHINUI_PRAAT_DRAW_SMOKE`,
   `SHINUI_AIRWINDOWS_CACHE_DIR`, `SHINUI_NO_BUILD_CACHE`). The user only approved renaming
   on-disk names. Keep, or revert?
4. **First commit.** Nothing is committed. Ask before committing, and use no attribution
   lines.
5. **App icon.** `src-tauri/icons/icon.png` is a **placeholder**: a plain dark 256×256 square
   Claude generated.
6. The Solid version was pinned to **1.9**, because vite-plugin-solid 2.x and lucide-solid
   declare `solid-js ^1`; Solid 2 needs vite-plugin-solid 3 (still `next`). That's technical,
   but worth mentioning.

The user interrupted the last attempt to ask questions 1-4 in order to request this handoff. Ask
them again, in the user's style: separately, with a recommended option first.

---

## 5. Repository layout

```
shinui/
├── Cargo.toml              workspace: crates/shinui-core, crates/airwindows-sys, src-tauri
│                           (all three are default-members, so `cargo test` covers the Airwindows smoke test)
├── crates/
│   ├── shinui-core/        tui-wave's non-UI code as a LIBRARY (lib.rs, no main)
│   │   ├── build.rs        deflates the 5 catalogs into OUT_DIR (include_bytes)
│   │   ├── src/{model,commands,audio,cdp,praat,airwindows,bin,config.rs,lib.rs}
│   │   ├── assets/praat/record.praat   (include_str'd built-in)
│   │   └── tests/fixtures/ (tests open them via cwd-relative "tests/fixtures/…")
│   └── airwindows-sys/     ~1040 C++ TUs from third_party/airwin2rack, cached build (see its CLAUDE.md)
├── src-tauri/              Tauri 2 app crate "shinui" (lib name shinui_lib)
│   ├── src/lib.rs          commands: open_file, peaks, samples, play, halt, transport
│   ├── tauri.conf.json     identifier, window 1200×760, devUrl :1420, CSP
│   ├── capabilities/default.json   core:default, set-title, dialog open/message
│   └── icons/icon.png      PLACEHOLDER
├── src/                    SolidJS frontend
│   ├── App.tsx             the whole waveform view (toolbar, overview, ruler, lanes, status bar)
│   ├── api.ts              typed invoke wrappers (binary ArrayBuffer for sample data)
│   ├── format.ts           hms(), rulerLabel(), niceStep()
│   ├── theme.ts / styles.css   Catppuccin roles
│   └── main.tsx
├── index.html, vite.config.ts (port 1420 strict), tsconfig.json, package.json, bun.lock
├── third_party/            git submodules (index pins below)
│   ├── praat-audiotools    6e1dc0901a41b623ae5eb47cad41100b9520b8b4 (branch main)
│   └── airwin2rack         91b33438f501a03aee1d6bab5528baa6cdf0e556 (nested submodules NOT needed)
├── cdp/                    CDP binaries (git-ignored)
├── docs/, scripts/, tools/ from tui-wave (converters incl. convert_praat_audiotools.py and
│                           convert_soundthread_catalog.py, vector-chain presets, exclusion list)
├── reference/tui-wave/     NOT compiled. src/ui (65k lines incl. 56k-line app.rs), src/main.rs,
│                           README, DOCUMENTATION, CHANGELOG, PRAAT-PLAN, MANUAL_TESTING, root CLAUDE.md,
│                           github-CLAUDE.md, CDP/Praat TODO notes, Release8 PDF, tui-wave Cargo.toml
├── LICENSE, THIRD_PARTY_NOTICES.md
├── RESUME.md               short day-1 status
└── HANDOFF.md              this file
```

Nested `CLAUDE.md` files carried over with the code. They're detailed and still accurate about
behaviour; only paths and names say tui-wave:
- `crates/shinui-core/src/{model,audio,commands,airwindows,model/cdp,model/praat}/CLAUDE.md`
- `crates/airwindows-sys/CLAUDE.md`
- tui-wave's root `CLAUDE.md`, now at `reference/tui-wave/CLAUDE.md`

Read them before touching a subsystem. shinui has **no root CLAUDE.md of its own yet**. Consider
proposing one, and ask the user first.

---

## 6. Changes made to the copied core (vs tui-wave HEAD)

- **`src/lib.rs`** is new: `pub mod` for airwindows, audio, cdp, commands, config, model, praat.
  - It adds `pub const REPO_ROOT = concat!(env!("CARGO_MANIFEST_DIR"), "/../..")`.
  - Every `env!("CARGO_MANIFEST_DIR")` in core sources became `crate::REPO_ROOT`. They all
    pointed at repo-root things: `third_party/`, `docs/`, `cdp/`.
- **`praat::runner`**: `crate::ui::app::praat_state_dir()` → `state_dir()`. That was the only
  UI dependency in the core.
- **Renames in non-comment lines**: `"tui-wave"` → `"shinui"`, `tui-wave-tmp` → `shinui-tmp`,
  `tui_wave_` → `shinui_`, `TUI_WAVE_` → `SHINUI_`.
  - **Exception, reverted on purpose:** `RECORD_KEY` stays
    `praat_generative_synthesis_tui_wave_record`. It's a catalog key that
    `praat_catalog.toml` carries, not an on-disk name. Renaming it broke a test.
  - To rename it for real, regenerate the catalog with the converter, and ask the user.
- **Test `praat_setup_commit_matches_the_catalog` was replaced** by
  `praat_submodule_pin_matches_the_catalog`. It runs `git -C REPO_ROOT ls-files -s
  third_party/praat-audiotools`, which reads the pin from the index and works before the first
  commit. This test caught that `git submodule add` had first recorded upstream HEAD (bb2968f),
  so the pins were re-`git add`ed.
- **`model/waveform_cache.rs`** is new: copied from `reference/tui-wave/src/ui/waveform_cache.rs`.
  It's pure logic, the min/max pyramid with `min_max(SampleSource, start, end)`.
- **`model::io::DitherRng`** went from `pub(crate)` to `pub`, which fixed a private-type-in-public-API
  warning.
- **`model/praat/rewrite.rs`**: an indented doc-comment line was fenced as ```` ```text ````.
  As a library, rustdoc compiled it as a doctest.
- **`Cargo.toml` (core)**: tui-wave's deps minus ratatui, ratatui-image, crossterm and font8x8.
  `image` now enables the `png` feature explicitly, because tui-wave got it through
  ratatui-image.
- **`crates/airwindows-sys/build.rs`**: env vars and the cache dir were renamed
  (`~/.cache/shinui/airwindows`).

The core still contains tui-wave behaviour tied to terminal concepts in places, for example
`config.rs` key bindings. Leave it alone until a GUI feature needs it.

---

## 7. The Tauri backend (`src-tauri/src/lib.rs`)

- State: `AppState { loaded: Mutex<Option<Loaded>> }`, where `Loaded` holds
  `{ doc: Document, caches: Vec<WaveformCache>, engine: Option<AudioEngine> }`.
  - There's one open document for now. Multiple buffers and undo history are future work.
- **`open_file(path)`**:
  - For a `.wav`, it calls `wavread::probe` first. If `resident_bytes > max_resident_mb`, it
    returns `Err("files over N GB aren't supported yet")`.
  - Otherwise it calls `io::load_audio`, then `WaveformCache::build_all`, then
    `AudioEngine::try_new_lazy`.
  - It returns `FileInfo`, camelCase: name, path, channels, sampleRate, bitsPerSample, frames,
    peaks, playbackAvailable.
- **`peaks(channel, start, framesPerColumn, columns)`** returns raw LE `f32` min/max pairs as
  `tauri::ipc::Response` (an ArrayBuffer in JS).
  - The frontend asks for one column per device pixel.
  - Columns past the end of the file are NaN. `columns` is capped at 16384.
- **`samples(channel, start, count)`** returns raw `f32` samples for sample-level zoom, up to
  65536.
- **`play(from, end?)`** calls `engine.load_if_needed(&doc.channels)`, then `play_bounded` or
  `play`.
- **`halt()`** calls `engine.pause()`. Both Pause and Stop use it; the frontend decides what
  happens to the playhead.
- **`transport()`** returns `{playing, position}` from the engine atomics and calls
  `release_if_finished()` when stopped.
- **Rule: never send sample data as JSON.** It goes as binary Responses only, bounded by screen
  width.

## 8. The frontend (`src/App.tsx`)

Signals: file, viewStart (fractional frames), fpp (frames per CSS pixel), cursor, selection,
playState (`stopped`/`playing`/`paused`), playhead, follow, laneScroll, area, overviewW.

Canvases:
- **wave**: gutter plus lanes. It refetches on view, size or scroll changes and uses a draw
  token to drop stale async results.
- **overlay**: cursor, selection, playhead. It's cheap and redraws at 60 fps.
- **ruler**
- **overview**: a merged min/max across channels, fetched once per file and width.

Other behaviour:
- When fpp < 1, a lane draws a polyline of raw samples, with sample dots at 6 px or more per
  sample.
- Playback polls `transport` once per animation frame. A "not playing" answer within 300 ms of
  a start is ignored, because the engine flips its flag only when its thread handles the
  command.
- The vertical scrollbar is a separate thin `div.vscroll` with a spacer. Ctrl+wheel updates
  `laneScroll`, and an effect syncs `scrollTop`.
- Zoom is clamped between 64 px per sample and "whole file fits".

**Status:** `bun run tauri dev` launched, and the user reported "it worked great" (2026-12-01).
- The `VM … received NeedDebuggerBreak trap` line printed when the window closed is WebKitGTK
  noise.
- Not yet checked one by one:
  - opening with the dialog and by drag-drop
  - wheel zoom, Shift-scroll, Ctrl-scroll
  - overview drag
  - selection, Shift+click
  - Space/P/Stop semantics and selection-only playback
  - page-follow
  - 8+ channel files
  - the error dialog
  - HiDPI rendering

---

## 9. Commands

```bash
cd /home/dingus/scripts/shinui
bun install                      # if node_modules is missing
bun run tauri dev                # runs vite on :1420 and the app; watches the Rust crates
bun run build                    # tsc --noEmit + vite build (frontend check)
cargo build -p shinui            # Tauri crate
cargo test --no-fail-fast -p shinui-core -p airwindows-sys   # ~843 core tests + Airwindows
cargo test -p shinui-core --doc  # doctests (0 today, but they must compile)
git submodule update --init      # plain --init, NOT --recursive (airwin2rack's own submodules are unused)
```

Last results (2026-12-01):
- core 843 passed, 0 failed
- airwindows-sys tests passed
- doctests OK
- `cargo build -p shinui`: no warnings
- `bun run build` passed

Env-gated sweeps carried over from tui-wave:
- `SHINUI_CDP_SMOKE=1`: full CDP catalog against the real binaries in `./cdp`
- `SHINUI_PRAAT_SMOKE=1`: all Praat scripts against the real `praat`. Praat 7.0.03 is
  installed, and the sweep takes long.
- `SHINUI_PRAAT_DRAW_SMOKE=1`

Toolchain on this machine: cargo 1.100.1, bun 1.4.5, node 26, WebKitGTK 4.1 (2.54.3).
- Tauri crate 2.13.0, `@tauri-apps/api` 2.13.0, plugin-dialog 2.9.0, vite 8.4,
  TypeScript 7.0.2, solid-js 1.9.x.
- tui-wave's README says the first Airwindows C++ build takes minutes; after that it's cached.

---

## 10. Gotchas learned so far

- **zsh is the shell.** Unquoted `?` or `*` in commands (e.g. `--include=*.rs`, "tracked?")
  fail with "no matches found" and abort the command. Quote globs, or write longer edits as a
  Python script file in the scratchpad.
- **Doc comments now compile as doctests.** Indented 4-space lines in `///` comments become
  code blocks. Fence non-Rust snippets as `text`.
- **Catalog keys are data identifiers.** Presets and the catalog TOML refer to them. Never
  bulk-rename them.
- **The Praat catalog is tied to the submodule commit.** Praat fills a `form` positionally, so
  a mismatched script commit gives plausible *wrong* audio. Bumping praatAudioTools needs the
  converter run. tui-wave's `scripts/bump-praat.sh` also edits `setup.sh`, which doesn't exist
  here; adapt it before use.
- **`AudioEngine` holds `Cell`s.** It's `Send` but not `Sync`, so it lives behind the state
  `Mutex`.
- **Solid 2 isn't usable yet** with the stable vite-plugin-solid or lucide-solid.
- The `.gitignore` also ignores `/cdp/`, `/target`, `/node_modules/`, `/dist/` and
  `/src-tauri/gen/`.

---

## 11. Next steps (proposed; confirm each with the user)

1. Ask the open questions in section 4. Commit only if approved.
2. Finish the hand checks in section 8 and fix what's off.
3. Plan the next milestones *with the user*. Candidates, each bringing UI decisions to ask
   about first:
   - **Editing basics**: cut/copy/paste/delete with the core's `History` (per-document undo),
     save/Save As, multiple open buffers. tui-wave had a Buffers panel; ask what the GUI
     convention should be (tabs?).
   - **Process browser + parameter forms** for the 1362 processes (CDP 405, Praat 457,
     Airwindows 500), with previews. The core's `ProcessDef`/catalog/runners are ready.
   - **Praat drawing scripts** (the user's stated priority among the Praat work): canvas input
     plus script rewrite, one script at a time.
   - **Offline patcher** (node graph) over the existing chain DAG
     (`model/cdp/chain.rs`: `BranchSource::From(Path)`, memoized `finished_outputs`). The
     terminal-only `MAX_SPLIT_DEPTH = 2` limit can go.
   - **Large-file streaming** (core support exists: `StreamedSamples`,
     `AudioEngine::try_new_streamed`, `waveform_cache::Builder`), with a progress UI.
   - Markers/cue points, head/tail marks, multichannel tools, export (FLAC/MP3).
4. Keep a feature-parity checklist against tui-wave's README "What it does" list so nothing is
   silently dropped.
