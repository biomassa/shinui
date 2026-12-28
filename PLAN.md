# shinui: plan of action

This is the working plan. Update it as tasks finish or decisions change; it is the single place
to check before choosing what to do next. It was started on 2026-12-07.

Status marks: `[ ]` not started · `[~]` in progress · `[x]` done · `[?]` blocked on a decision.

Mockups (Design canvas, private): https://claude.ai/artifact/GdZUvoPEJV3TWJyRX9WvFq
(the Editor window and the Node window).

---

## 0. Goals

1. **Waveform editor.** A "basic" editor with all of tui-wave's features, including single
   processes applied from the editor.
2. **Node window.** A separate window that replaces tui-wave's Process Chains: a free node graph
   in the style of SoundThread, with CDP, Praat and Airwindows nodes, and easier to use.
3. **Praat without its batch-mode limits.** Real GUI input (canvases, full forms, picture
   output) for praatAudioTools, so users never touch Praat itself.

Guiding rule: **use the full benefit of a GUI.** tui-wave (`reference/tui-wave`) is a
specification of *behaviour and correctness* (measured DSP results, Praat quirks, catalog
rules), never the design for the UI or the API.

---

## 1. Decisions taken (don't re-ask)

**Editor**
- Open buffers are shown in a **Files sidebar** on the left. Undo is Ctrl+Z; redo is
  Ctrl+Shift+Z or Ctrl+Y.
- A process result that makes a new buffer **opens it and switches to it**.
- Jobs run **in the background**, with a jobs list in the status bar (progress, step, elapsed
  time, a cancel button per job). **Playback is not paused** while a job runs.
- Up to **CPU cores − 1** jobs run at once (adjustable).
- If the source buffer is edited while a job runs, the result is never spliced into the
  shifted audio. shinui **asks: open it as a new buffer, or discard it**.
- Preview **renders automatically** after a short pause in parameter changes, plays in a
  loop, and has an **A/B (bypass) toggle**. Apply reuses the render if it is still current.

**Node window**
- It is its **own OS window**.
- **Input nodes** take a buffer selection, a whole buffer or a file. **Output nodes** send the
  result to replace the selection, to a new buffer, or to a file. A patch is its own saved file.
- **Explicit Analyse and Resynthesise nodes** and typed ports (audio, spectral). Feeding a
  two-input spectral output straight into a spectral process is allowed, with an unobtrusive
  warning.
- **One cable per inlet.** Mixing goes through a **Mixer node** with any number of inputs and a
  gain per input.
- FFT size and overlap are set **on each Analyse node**, with a patch-wide default for new
  Analyse nodes.
- Each node's result is cached on disk (keyed by inputs and parameters), so an edit re-renders
  only that node and what follows it. The cache defaults to **10 GB** (adjustable) and evicts
  the least recently used results first. It has a clear-cache action.
- Random nodes store a **seed**, which is part of the cache key. A **re-roll** action picks a
  new seed.
- The importer converts tui-wave chain presets and `docs/vector-chain-presets`. It **inserts
  explicit Analyse and Resynthesise nodes** where tui-wave converted implicitly, so imported
  patches sound the same.
- The interface will be refined **after a working version exists**. The user judges
  SoundThread's pain points hands-on.

**Engine details** (settled 2026-12-07, see `docs/executor-design.md` §13)
- Praat scripts that write to shared places (temp/home/prefs/script folder) are flagged by the
  converter and run one at a time; everything else runs in parallel.
- The cache recognizes input audio by a content hash. The in-memory budget is 2 GB
  (adjustable). Cached audio is stored as 32-bit float WAV.
- Nodes have a bypass toggle where their input and output types match.
- The editor's process panel always shows FFT size and overlap for spectral processes.
- A saved patch whose Input is an unsaved buffer: shinui offers to save the buffer. If you
  decline, the Input is stored as unassigned.
- Glob outputs in graphs are a set. Downstream nodes run once per item, and the set ends at an
  Output or a Mixer.
- A buffer with a running job shows progress in the sidebar and an overlay over the range being
  processed.

**Engine**
- A **new graph engine** goes in `shinui-core`. From tui-wave it copies the per-backend job
  preparation and the measured rules, not the tree-walking chain engine. `reference/` stays
  untouched.
- Technical: the executor is a plain library that sends events and doesn't depend on Tauri.
  Buffers get stable IDs. Each job can be cancelled on its own. The runners become a worker pool.

**Praat**
- Two tracks run in parallel:
  - the terminal-only limits, which go away with the forms milestone;
  - the drawing scripts: all five, with **Spectral Painter as the pilot**, one at a time.

---

## 2. Milestones and tasks

### M0. Housekeeping (open questions carried from HANDOFF.md)
- [?] Open-dialog filter name "Audio files" (chosen without asking)
- [x] Track all `.md` files (the `*.md` ignore rule was removed, 2026-12-07)
- [?] Keep or revert the `TUI_WAVE_*` → `SHINUI_*` env-var renames
- [x] First commit + private repo `biomassa/shinui` (2026-12-07)
- [?] App icon (`src-tauri/icons/icon.png` is a placeholder)
- [ ] Hand-check the waveform view (HANDOFF §8 list)

### M1. Headless executor + buffers + undo
- [~] Design note `docs/executor-design.md` (drafted 2026-12-07, awaiting review): ONE note for the executor **and** the graph
      model (graph, typed ports, scheduler, per-node cache), so the executor runs graphs from
      the start and a single process is a one-node graph. The user reviews it before any code.
- [x] Step 1, concurrency checks (2026-12-07): CDP and Praat are safe in parallel; some
      praatAudioTools scripts write to shared places (design note §5.3)
- [x] Step 2 (2026-12-07): `shinui-core::engine::buffers` (stable IDs, per-buffer `History`,
      generation counting sample changes only); `src-tauri` keeps one `BufferStore`; commands take
      a buffer ID; `Command` is now `Send`. Opening a file still replaces the shown one until the
      Files sidebar exists. Hand-checked in the app by the user
- [x] Step 3 (2026-12-07): `shinui-core::engine::graph`: nodes, typed ports from `IoKind`
      (audio, spectral, sets), edges, N-input Mixer ports, validation (missing inputs, types,
      cycles, sets into a selection, FFT mismatch, bypass) and the dual-spectral warning. 15 tests.
      Not yet: patch file (M3), sample-rate/channel checks (need audio, at run time)
- [x] Step 4 (2026-12-07): `shinui-core::engine::cache`: XXH3-128 keys over everything that
      changes a result, content-hashed inputs (~3.2 GB/s), envelopes keyed by shape, bypass
      shares its input's key; disk store (staged commits, no index file, LRU eviction, pins,
      clear); in-memory LRU. 14 tests
- [x] Step 6 (2026-12-07): explicit spectral nodes. New planners `plan_analyse`,
      `plan_spectral_node`, `plan_resynthesise`; runner reads binary `.ana` results;
      `engine::spectral`. Bit-exact against `plan_job`, `plan_ana_chain` and `plan_dual_ana` with
      the real CDP binaries (incl. window-count params, mono reuse, `spec grab`)
- [x] Step 7 (2026-12-07): the engine.
  - `engine::scheduler` (`Engine`): renders, runs shared by key, per-run cancel, memory → disk →
    compute, delivery (splice with the Airwindows tail rule, new buffers, files), and stale or
    rate-mismatch results kept and offered (`NeedsDecision`).
  - `engine::exec`: the node executor trait and the real CDP/Praat/Airwindows/native one.
  - `engine::value`: values and their cache format. `engine::apply`: the editor's small graphs
    (`apply_process`).
  - The waveform pyramid moved into `Buffer`.
  - 11 scheduler tests with a fake executor, plus smoke tests with real CDP, Airwindows and Praat.
  - **Interim:** every Praat job runs in the shared-writes lane until the converter flags the
    unsafe scripts.
  - Decided with the user afterwards: a result for a buffer closed meanwhile → ask (new buffer
    or discard); a set written to a file → `name_1.wav, name_2.wav, …`; **applies that splice into
    one buffer queue** (the next one snapshots when the previous finishes); previews don't queue
  - Not yet: per-item set runs in graphs (M3), N-input Mixer (step 8), Tauri bridge (step 9)
- [ ] Converter pass: flag Praat scripts that write to shared places (`praat_shared_writes`);
      the scheduler puts flagged scripts in the pool's `PRAAT_SHARED_LANE` (lane support done in
      step 5); per-job Praat `--pref-dir`
- [x] Step 5 (2026-12-07): `engine::pool` (slots = cores − 1, changeable at run time; per-job
      cancel; exclusive lanes; panics caught; progress/overdue channel) and `engine::backends`
      (CDP, Praat and Airwindows job bodies on the pool). CDP and Airwindows tested in parallel;
      the Praat adapter has no test of its own yet (needs a planned job: step 7). Found: reverb
      plugins like Galactic aren't repeatable between renders (airwindows/CLAUDE.md)
- [x] Single-process apply: plan → submit → result → splice (one undo step) or new buffer
- [x] Stale-result check and its prompt
- [x] Step 8 (2026-12-07): Mixer with any number of inputs (`native::mixer_def(n)`, legs named
      A…Z, AA…; the catalog's two-leg entry is unchanged) and `graph::node_def` giving a Mixer
      node its matching definition; automated leg gains applied per sample
      (`native::mix_automated`). This fixed a tui-wave gap: gains were declared automatable but
      read as numbers, so a curve fell back to the default. Automation per node (projected onto
      the node's own input duration) was already done in step 7. Leg names are placeholders for M3
- [x] Step 9: engine in the app, Files sidebar, buffer switching, undo/redo. Decided 2026-12-07:
  - the jobs list and the decision prompt move to M2, with the process panel that can trigger them;
  - sidebar text as in the mockup ('FILES', 'N open', '48 kHz · 24-bit · 2 ch · 3:12', an orange
    dot with tooltip 'Unsaved changes', '· not saved'), to be refined after seeing it;
  - a result buffer is named '<source> – <process>' (generators: the process name);
  - closing: × on the hovered row and Ctrl+W, asking if unsaved (close anyway or cancel until
    Save exists)
  - Built: `src-tauri` runs on the core `Engine` (open, list, close, undo/redo, selection sync,
    peaks/samples/playback per buffer, engine events forwarded); `src/Files.tsx` sidebar; buffer
    switching keeps each buffer's zoom/scroll/cursor/selection; Undo/Redo toolbar buttons and
    Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y; Ctrl+W. Builds and tests pass. Hand-checked by the user: all works
    (2026-12-07). Close-dialog wording is mine: title "Close <name>?", text "<name> has unsaved
    changes.", buttons "Close anyway" / "Cancel"; review it
- [ ] Tests: core executor tests without Tauri; a smoke test per backend

### M1+. Menu bar (user, 2026-12-07)
- [x] Themed in-window menu bar (`src/MenuBar.tsx`): click, hover-switch, Alt+letter / F10,
      arrows, Enter, Esc
- [ ] macOS: native global menu instead (built when macOS can be tested)
- [x] Menus as in the mockup: File, Edit, View, Play, Process, Window, Help. Items appear only once
      they work (no greyed future entries)
- [x] Shortcuts accepted: Ctrl+Q quit, Ctrl+A select all, Esc select none, Ctrl+= / Ctrl+- zoom,
      Ctrl+E zoom to selection, Ctrl+F fit whole file, Ctrl+B Files sidebar, Home / End,
      Ctrl+Tab / Ctrl+Shift+Tab next / previous file, Ctrl+/ shortcuts list
- [x] One command table (`src/commands.ts` + `commands` in App.tsx) drives the menu, the keys
      and the shortcuts list (Help ▸ Keyboard shortcuts)
- [x] Hand-checked by the user: works fine (2026-12-07). Wording and behaviour I chose, open to
      review later:
  - quit prompt: "Quit shinui?" / "N files have unsaved changes." / "Quit anyway" / "Cancel";
    closing the window the OS way asks the same
  - About: "shinui <version>"
  - zoom in/out steps by 2×, around the cursor (or the view's middle)
  - Home / End clear the selection and move the cursor (as in Audacity)
  - shortcuts list layout

### M1½. Rendering performance test (SKIPPED by the user, 2026-12-07: go straight to M2; revisit if drawing feels slow)
Tauri's weak spot is canvas speed in WebKitGTK (Linux), which is what shinui draws most. A one-
to-two-day test, before the UI-heavy milestones:
- [ ] A 56-channel take at HiDPI with a 60 fps playhead, zoom and scroll: frame times on
      WebKitGTK (the user's machine: Wayland, Intel Iris Xe, WebKitGTK 2.54) and on Windows
      (WebView2)
- [ ] A node canvas with ~150 nodes and cables: pan, zoom, drag a node
- [ ] If WebKitGTK struggles: try WebGL for waveforms and cables inside Tauri
- [ ] Only if that also fails: reconsider the frontend (egui with wgpu, Electron). The core
      is UI-independent, so only `src/` and `src-tauri` would change
- [ ] Report results and a recommendation to the user

### Editors over the waveform: Render + Close (user, 2026-12-08)
- [x] Every editor over the waveform (curves, markers, wide tables, lanes, UPIC's arcs) gets a
      "Render" button before "Close" (which replaces "Done"): Render applies what is drawn and
      renders the preview without closing; Close applies too and closes; Cancel puts back what
      the process had when the editor opened, even after Renders. (Before: edits only applied on
      Done, which read as "the arcs don't register".) Render also plays the preview once it is
      ready (at once if nothing changed). Built and confirmed by the user 2026-12-08.

- Decided 2026-12-09 (user): no browser right-click menu anywhere (text fields keep theirs);
  shinui menus come per place, each asked first; dev builds open the inspector with Ctrl+Shift+I.

### Node window feedback (user, 2026-12-09)
- [x] Opening it: Process ▸ Node window (first item, Ctrl+Shift+N; moved from Window) and a
      toolbar button after Loop: node-graph icon + "Nodes", tooltip "Node window (Ctrl+Shift+N)".
- [x] Render: the Render button reads "Rendering…" with a progress bar (uncached nodes done of
      to do); Output nodes show "Rendering" then "Done" (green) until the patch changes; the top
      bar says "Rendered → <file>" / "replaced the selection in <file>" (also when all was
      cached); failures show as before. Fixed: a fast job's events arriving before its id was
      known were dropped; a node that just finished no longer flashes "Needs render".
- [x] Nodes keep their size once placed: the status line and progress bar always have their room
      (process, Output, Analyse, Resynthesise nodes).
- [x] Node-window failures show only there: on the node and as "Render failed: <reason>" (red,
      13 px) in the top bar; decisions (file edited, rate/channels differ) as the editor's card in
      the node window's corner; the editor shows no cards for node-window jobs. A failed preview
      isn't retried until the patch changes (it blinked). Long messages wrap in the top bar.
- [x] Channels: a mono-or-stereo node given more channels asks in the top bar "Too many
      channels for <node> process, insert the channel mixer?" Yes / No (the user's wording); Yes
      puts Mix Multichannel to Stereo before it (left of it, scrolled into view) and wires it.
- [x] Praat pictures in the node window (built and checked 2026-12-09 with Zero DC Offset; decided 2026-12-09): drawing-capable Praat nodes (a
      toggle named Draw…/Show…/Visuali…, `praat::plan::is_picture_toggle_name`) always have a
      picture outlet under the audio one; cabling it turns those toggles on, no picture cable
      turns them off (the toggles are hidden in the node window; the editor panel keeps them).
      Lavender #b4befe outlets and cables, "Picture" in the legend. A Picture node (Utility):
      starts 320×240, resizable by its corner, shows the source's latest picture ("No picture
      yet." before), click opens the large viewer; doesn't render by itself; one outlet can feed
      several Picture nodes. Window-only like Envelope modules (not sent to the engine).
- [x] Following the editor (decided 2026-12-09): Input nodes have a source "Active file" (first
      in the list) that follows the file focused in the editor; Inputs on a specific file stay
      on it; new Inputs (and the starter's, and preset Inputs) start on "Active file"; Inputs
      from before (no setting) become "Active file" once. The top bar shows "· Active: <file>"
      after the patch name. Following doesn't count as an unsaved change.
- [x] Bypass on process nodes: a text toggle left of the headphones reading "On" (lit) or
      "Off" when bypassed (user: the glyph was too small), key B on the selected nodes, Edit ▸
      Bypass.

### Presets in the node window (user, 2026-12-09, "rather urgently"; Edit paused for it)
- [x] Per-node presets (built and checked on Xvfb 2026-12-09), shared with the editor's process panel (same store per process): the
      preset row ("Preset: Default", Factory / Yours, Save, Rename, Delete) in the inspector and
      in Edit all, plus a compact dropdown row under each node's title (no Save there). Rename
      added in the editor too. Saving over one of yours asks "Replace “<name>”?" Replace /
      Cancel. A setting driven by an envelope cable keeps its cable; the preset sets the rest.
      Times (decided 2026-12-09): a preset remembers the length it was saved over and loading
      stretches its times to the editor's selection or the node's input (new in the editor too);
      older presets without a length are fitted to the node's input (not rendered yet: the last
      time falls at the end). A node setting with its own curve or a cabled envelope saves the
      curve as it sounds; loaded into a node it becomes an own curve unless a cable is plugged in.
      A node remembers its preset name (in the patch file) until a setting is edited; the name
      stays out of the render key. Stored form = the editor's (seconds + Breakpoints) plus
      `duration`; conversion in Rust next to `node_form`.
- [x] Patch presets (built and checked on Xvfb 2026-12-09): a "Presets" menu in the node window: "Save Patch as Preset…", "Manage
      Presets…", then each preset with a submenu Open / Insert (menu bar gains submenus).
      Factory group = the 13 Vector Chains; yours stored as patch files. Open replaces the
      patch (asking about unsaved changes); Insert adds its nodes beside, one undo step. Inputs
      point at the editor's active file (keeping Selection / Whole file), unassigned with none.
      Panel "Patch presets": Open, Insert, Rename, Delete, Close; empty "No patch presets yet.";
      saving asks "Preset name" with Save / Cancel.
      Decided after the check (2026-12-09): Factory entries, a separator line, then yours (no
      group headings in the menu); Insert scrolls the view to the inserted nodes when any is out
      of view; an opened preset counts as unsaved and is titled after it; the Manage panel stays
      open after Open / Insert; the inspector's preset row sits above Listen / Bypass.

### M1′. Editor parity: every tui-wave feature, in a modern GUI (user, 2026-12-08)
"It has to have ALL tui-wave features but in a modern, ergonomic GUI approach." The core already
holds tui-wave's tested code for almost all of these (`shinui-core::commands`, `model::*`); the
work is the GUI around it. tui-wave's behaviour is the spec (reference/tui-wave/DOCUMENTATION.md,
sections cited); every area's interface gets design questions and mockups before it is built,
and nothing below is dropped without asking. Inventory taken 2026-12-08 (tui-wave's ~100
actions); already in shinui: open, file switching and close, waveform view with zoom/scroll,
selection, select all/none, Play/Pause/Stop with playhead and follow-scroll, undo/redo,
every CDP/Praat/Airwindows process with preview, A/B and Apply.
- [x] A. Save (§13) — built and checked on Xvfb 2026-12-09 (Save As 24-bit header verified, close
      prompt → Save in place keeps 24-bit). Decided 2026-12-09 (user): Save As = system file dialog first, then a small
      "Save As" panel (the file name, "Format" 16-bit / 24-bit / 32-bit float, "Dither" greyed at
      32-bit float, Cancel / Save); plain Save keeps the file's own format (dither as last chosen
      for it); Save All = Ctrl+Alt+S; File menu Save (Ctrl+S), Save As… (Ctrl+Shift+S), Save All,
      and a toolbar "Save" next to Open; close/quit prompts "Save changes to “<file>”?" Save /
      Don't save / Cancel and "<n> files have unsaved changes." Save all / Don't save / Cancel;
      Save All asks Save As for never-saved results and FLAC/AIFF sources (same name with .wav),
      Cancel skips one and leaves it marked; errors "Can't save file", "<file>: <reason>".
      tui-wave's spec: Save, Save As (16/24-bit int or 32-bit float, dither), Save All;
      staged writes; FLAC/AIFF sources redirect to Save As; dirty state; close/quit prompts
- [x] B. Export (§11, §13) — built and checked on Xvfb 2026-12-10 (regions, channels, MP3 refusal). Decided 2026-12-10 (user): File menu Export… (FLAC/MP3), Export
      Regions… (Ctrl+Shift+E, greyed without markers), Export Channels…, after Save All, no
      toolbar buttons. Export… like Save As: save dialog first (FLAC/MP3 by its file type), then a
      panel "Export": FLAC "Depth" 16-bit / 24-bit (the file's own if 16, else 24), MP3 "Bitrate"
      128–320 "<n> kbps" (320); the reason replaces Export when >2 channels or an MP3-illegal
      rate. Regions and Channels: a panel with Folder (the file's folder, "Choose…"),
      Subfolder, options; Regions: Base name, Depth (the file's), Dither (off), Limit length (ms,
      off 1000), Normalize (dBFS, off 0.0), Fade in (ms, on 5), Fade out (ms, on 5), line "<n>
      regions → <base>-001.wav … <base>-<n>.wav"; Channels: rows "Ch <n>" Mono / Skip / Pair
      with next (tui-wave's defaults) with the output name. Existing files: "<n> files already
      exist in <folder>. Replace them?" Replace / Cancel. Done: status bar "Exported <file>" /
      "Exported <n> files to <folder>"; errors "Can't export".
      tui-wave's spec: FLAC and MP3 (1-2 channels, CBR, rate checks), Export Regions
      (subfolder, base name, depth, dither, optional limit length / normalize / fade in / fade
      out per region), Export Channels (Mono / Skip / Pair with next per channel, zero-padded names,
      markers carried over)
- [x] C. Edit (§7) — built and checked on Xvfb 2026-12-09 (48 kHz stereo pasted into 44.1 kHz mono
      through the Paste panel with L + R and Resample; Cut, Delete, Copy to New File, New File from
      Left Channel). Decided 2026-12-09 (user): Edit menu Cut Ctrl+X, Copy Ctrl+C, Paste Ctrl+V,
      Delete (Del), Copy to New File Ctrl+Shift+C, New File from Left Channel / Right Channel (no
      keys), no toolbar buttons; Paste replaces a selection, afterwards nothing selected and the
      cursor after the pasted audio; when the clipboard's rate or channel count differs, one
      "Paste" panel ("Clipboard: <rate>, <n> ch", "This file: …", "Sample rate" Resample / Paste
      as is, "Channels" with one row per target channel "Ch n ←" choosing "Clip n", "All (sum)"
      ("L + R" for a stereo clipboard) or "Silence", defaults by tui-wave's rule; Cancel / Paste);
      new files named "<name> copy", "<name> L", "<name> R" (repeats get 2, 3, …).
      Also decided: a new file becomes the active one; the Paste panel opens on Resample; Edit
      menu Undo, Redo | Cut, Copy, Paste, Delete | Copy to New File, New File from Left Channel,
      New File from Right Channel | Select all, Select none.
      tui-wave's spec: Cut, Copy, Paste (clipboard across files), Delete, Copy to new buffer,
      New from left / right channel; markers move with the audio; per-file undo already exists
- [x] D. Built-in processes (§8) — built 2026-12-09 (`model::cdp::builtin`, Backend::Builtin; checked on Xvfb:
      Auto-trim, Remove Empty Channels, Mix to Stereo, Reverse, Gain, the node sidebar). Decided 2026-12-09 (user): in the docked process panel (settings,
      auto-preview, Play preview, A/B, Apply), also listed in the Processes tab and Ctrl+K as
      "Built-in"; Reverse, Trim and Technical Fades apply at once (undo); keys only where
      tui-wave's are free here: Reverse Ctrl+R, Normalize Ctrl+N, Gain Ctrl+G, Trim Ctrl+T, Mix
      to Mono Ctrl+M; Process menu starts with them in groups: Reverse, Trim | Normalize, Gain,
      Fade In, Fade Out, Technical Fades | Resample, Mix to Mono, Mix Multichannel to Stereo,
      Remove Empty Channels | Remove DC Offset, High-Pass Filter, Auto-trim Silence.
      Round 2 (2026-12-09): range ones (Reverse, Normalize, Gain, Fade In/Out, High-Pass, Mix to
      Mono, Mix Multichannel to Stereo) are also nodes, the rest editor-only; Resample, Remove DC
      and Remove Empty Channels have no preview (Apply only, note "Acts on the whole file.");
      Apply to Selection / New buffer kept for range ones; tui-wave's defaults (Normalize 0.0
      dBFS, Gain 0 dB, Exp fades, High-Pass default cutoff, Remove Empty −48 dBFS, Resample
      48000, Technical Fades 5 ms whole file, Auto-trim threshold measured). Panels as in the
      mockup `builtin_process_panels_mockup` (Gain Mode Both / Per channel, Left / Right, "Soft
      clip (tanh)"; Mix to Mono rows "Ch n" dB + mute = −inf; Mix to Stereo header, rows L / R /
      Both / Skip + dB, "Limiter, ceiling", "L: n · R: n · Both: n · dropped: n"; Auto-trim
      "Threshold by" Noise floor / Peak, Threshold, Min. silence, Keep before, Keep after, Fade,
      "Remove gaps inside", "Snap to zero crossings", "<x>s of <y>s is silence · <n> gaps");
      simple rows: Normalize Target (dBFS); fades Curve Exp / Log / Linear; High-Pass Cutoff (Hz);
      Remove DC "Measure by" Median / Mean; Remove Empty Channels Threshold (dBFS) + "Removes <n>
      of <m> channels."; Resample Rate (Hz) list 22050…192000 plus typed; crumb "Built-in".
      After the build (2026-12-09): Mix to Stereo's ceiling defaults to −0.1 dB (as the mockup);
      "1 gap" singular; built-ins are pink #f5c2e7 in the node window; the
      Files list wraps long names instead of cutting them; every prompt has its own title (Close
      “<file>”?, Quit shinui?, Replace preset?, Unsaved patch, Files not open, Input without a
      file) so the niri rule (title ^(shinui|Nodes — .*)$) leaves dialogs unmaximized.
      Engine plan: preview through the engine (a built-in backend running the core Command on
      the input), Apply through the core Commands (undo, markers, rate/channel changes).
      tui-wave's spec: Reverse, Normalize, Gain, Fade In, Fade Out, Trim, Technical
      Fades, Resample, Mix to Mono, Mix Multichannel to Stereo (per-channel routing, dB, limiter
      and ceiling, summary counts), Remove Empty Channels (threshold), Remove DC Offset,
      High-Pass Filter, Auto-trim silence; selection or whole file; with undo
- [x] E. Markers (§9) — built and checked on Xvfb 2026-12-09 (M, T, double-click between). Decided 2026-12-09 (user): a thin line through all lanes and a flag with
      the name in the time ruler row, peach #fab387; drag flag or line to move (snaps with Snap
      on), double-click the flag to rename in place (Enter keeps, Esc cancels), right-click the
      flag: Rename…, Delete; double-click in the waveform selects between the surrounding
      markers (file start/end when none). tui-wave's keys: M insert ("Marker N"), Shift+M delete
      nearest, [ ] jump, { } extend the selection, (M with a marker already at the cursor inserts
      where the mouse is over the waveform; user, 2026-12-09); marker-aware like tui-wave: { } extend to the
      file's start / end with no marker that way; double-click between markers snaps with Snap on T markers at transients (whole file, one undo
      step), + / − threshold (13 dB default, 1–24, remembered), / and \ next/previous rising
      edge. A "Markers" menu right before Process (moved by the user from between Edit and View) (Insert Marker, Delete Marker, Rename Marker…,
      Previous / Next Marker, Extend Selection to Previous / Next Marker, Select Between Markers,
      Markers at Transients (<n> dB), Transient Threshold Up / Down, Previous / Next Rising
      Edge). "Transients <n> dB" in the status bar for a few seconds after + / − or T. Marker
      edits are undo steps and mark the file changed.
      tui-wave's spec: insert, delete, rename, drag; jump previous/next; extend the selection to
      a marker; double-click selects between markers; saved as WAV cue chunks; markers at
      transients with a threshold and rising-edge navigation
- [x] F decided 2026-12-10 (user): orange dashed lines, labels H1 / T1 one row below the
      marker flags; H adds at the cursor (at the mouse when the cursor already has a mark, as
      M), Shift+H deletes the nearest; Markers menu group "Add Head/Tail Mark" (H), "Delete
      Head/Tail Mark" (Shift+H), "Clear Head/Tail Marks"; drag moves a mark (honours Snap),
      right-click ▸ Delete; labels renumber by position. DISTMORE / scramble shortfall in the
      process panel (Preview/Apply off): "Needs 2 head/tail pairs; 1 found. Add marks with
      H." / scramble "Needs a head/tail mark. Add marks with H."; a too-small selection still
      widens to the whole file. Built and checked on Xvfb 2026-12-10 (H ×4, Shift+H, drag,
      right-click Delete, Clear and its undo, the DISTMORE note and greyed Apply/Play preview).
      Confirmed afterwards (user): colour #fe8019 (tui-wave uses maroon; peach is
      taken by markers here); error title "Can't change the head/tail mark"; marks are greyed
      on streamed files and over curve/formant views, like markers.
- [x] F. Head and tail marks (§10): insert, delete, drag; H/T roles by position; the
      `.headstails` sidecar; DISTMORE / scramble processes read them (shortfall shown inline)
- [x] Waveform drawing (user, 2026-12-09: "smooth and beautiful on every zoom level, while
      staying exact"): one anti-aliased envelope shape instead of a bar per column; each column's
      true min/max is joined to its neighbour's, so fast slopes are lines, not dashes; a hairline
      minimum; the sample line is rounded. The overview's frame around the visible range is gone
      (the shaded band shows it).
- [x] G + H built and checked on Xvfb 2026-12-09 (heatmap, fit, keys, snap, loop, ruler toggle). Decided 2026-12-09 (user): Left/Right one column, Alt+Left/Right one sample,
      PageUp/PageDown one screen, Up/Down zoom time around the cursor (Ctrl+=/- stay),
      Home/End stay; Shift + those extend the selection (from the cursor without one);
      Shift+Up/Down and Alt+wheel zoom amplitude, View ▸ "Fit amplitude to peak" (A) toggles a fit
      that follows edits, dB scale stays absolute; View ▸ "Time ruler" toggle (on, remembered);
      Edit ▸ "Snap to zero crossings" (Z), "Snap" in the status bar, remembered; Play ▸ "Loop" (L)
      plus a Loop toggle next to Stop, loops the selection or the file, remembered; Play ▸ "Cursor
      follows playback" (I, default off) and "View follows playback" (F, default on), remembered;
      View ▸ "Gradient" (tui-wave's heatmap: green ≤ −30 dB → yellow −6 dB → red 0 dB by level,
      on by default, no key, remembered). Multichannel playback gets tui-wave's fold gains
      (1/√ live channels per side), which shinui never set. The 0 dB marks show only at the very
      top and bottom, not where two channels meet (user, 2026-12-09).
- [x] G. Navigation and view (§4, §20): cursor movement, page, start/end, fine step, vertical
      zoom and fit-to-peak, dB scale, time ruler toggle, gradient shading; zero line
- [x] H. Selection and playback options (§5, §6): extend selection by keys, zero-crossing snap,
      loop playback, cursor-follows and view-follows playback; multichannel monitoring fold
      (check it matches tui-wave's: odd→L, even→R, √n of live channels, limiter)
- [x] I + J decided 2026-12-10 (user): lanes fill the window (96 px minimum) then scroll, plus View ▸
      Taller channels / Shorter channels (Ctrl+Shift+Up / Down, Ctrl+Shift+wheel; 24 px up,
      remembered per open file); tui-wave's keys , . (one channel) < > (one page) and View ▸
      Channel up / Channel down / Channel page up / Channel page down; "Ch n" (original number)
      at the top of each lane's gutter. Large files open streamed: the file is listed at once,
      its waveform area shows "Reading <file>… <n>%" with a bar and Cancel while the summary
      builds (other files usable); "streamed, read-only" after its details in the file list and
      "Streamed, read-only" in the status bar; tui-wave's allowed set exactly (navigation, zoom,
      view, selection, playback incl. loop/selection, Remove Empty Channels with undo, Export
      Channels, Save As; Save refused); other commands greyed, a key press notes "<command>
      doesn't work on a streamed file. Remove Empty Channels, then Save As or Export Channels to
      get a file you can edit."
      Node window stays openable; an Input node on a streamed file refuses Render/Preview with
      "Streamed file: too large to use as input" (user, 2026-12-10). Built 2026-12-10: open_path
      streams over max_resident_mb (summary read on a thread, stream-progress/ready/cancelled
      events), streamed playback (try_new_streamed), Remove Empty Channels on summary peaks as a
      channel-map edit with undo, streamed Save As (reopens the new file), streamed Export
      Channels; Remove Empty Channels greyed until the summary is read; gutter 60 px for "Ch n".
      Confirmed afterwards (user): lane steps ×1.25 / ×0.8 within 24–2000 px; gutter 60 px;
      Save As onto the streamed source says "Can't save over the file being read. Pick another
      name."; Remove Empty Channels stays greyed (no note) while the summary is read.
- [x] I. Many channels (§11): channel-window scrolling for 30-56 channels, per-channel view
- [x] J. Large files (§12): streamed read-only mode over `max_resident_mb` (progress while the
      summary builds; only the allowed commands), RF64/BW64 read and write
- [x] K decided 2026-12-10 (user): sidebar tabs OPEN · BROWSE · PROCESSES (FILES renamed OPEN).
      BROWSE: "↑" parent + path + "Choose…" folder button; "Filter" field + audition toggle
      (speaker, remembered; A key; the selected file plays after 300 ms at rest; Space stops);
      lists folders and WAV/FLAC/AIFF, hidden files left out; audio rows: name, then rate ·
      depth · channels · length from the header; starts at the last folder shown (first run:
      home). Keys: Up/Down, Home/End/PageUp/PageDown, Enter opens, double-click opens,
      Backspace parent, F2 rename, Delete trash, A audition; typing goes to the filter. Row
      right-click: Open · Rename · Move to Trash · Show in File Manager. OPEN row right-click:
      Save · Save As… · Rename · Reload from Disk · Close · Move to Trash (closes first, asks
      about unsaved changes). Rename: in place (F2 / right-click), Enter applies, Esc cancels;
      an open file is renamed on disk with its .headstails sidecar (unsaved: name only). Delete
      = system Trash after "Move <name> to the Trash?" Move / Cancel. File ▸ Reload from Disk
      (no key): "Reload <file>? Unsaved changes are lost." Reload / Cancel when dirty; clears
      undo. OPEN gets the same "Filter" field from 8 open files; Ctrl+F or / focuses it.
      Texts: "<name> already exists.", "No folders or audio files here.", "Nothing matches
      “<text>”.". [p]/[f]/[s] buffers move to L.
      Also decided (user): the OPEN filter keys / and Ctrl+F work only while the list has focus
      (they keep Next Rising Edge / Fit whole file elsewhere); the open count moves into the tab
      ("OPEN 3"). Confirmed afterwards: titles "Move to Trash", "Reload from Disk", "Can't
      reload"; tooltips "Parent folder (Backspace)", "Audition (A)"; OPEN list keys Up/Down
      switch, Home/End, Enter back to the waveform, F2 rename, Delete Trash; Reload from Disk
      after Save All; Reload and Trash greyed for a never-saved file. Built and checked on Xvfb
      2026-12-10 (a press outside the sidebar takes focus off its lists).
- [x] K. Files and buffers (§17, §18): a directory browser (filter, rename, delete on disk,
      audition while moving), buffer rename, reload from disk, search; pitch-curve and formant
      buffers ([p], [f], [s]) — the latter overlap M3's data types
- [x] L decided 2026-12-10 (user): editor and node window together.
      Editor: curves and formant data are rows in OPEN, indented under their source file, with
      badges Pitch curve / Formants / Formant snapshot; names "<stem> pitch", "<stem>
      formants", "<stem> @ 0:03.2" (a loaded curve keeps its file name); they close with their
      file. Process ▸ Pitch and Formants: Extract Pitch Curve · Load Pitch Curve… · Extract
      Formants (Pitch Bands)… · Extract Formants (Frequency Bands)… · Freeze Formant Snapshot
      at Cursor (extracts formants first when the file has none, pitch bands 8). Band panel
      (right, like the built-ins): "Bands per octave" 1–12 / "Channels per band" 1–256, both 8,
      button Extract. Curve editor: the waveform area shows the source dimmed with the curve
      in Hz (log); drag points, double-click adds, right-click removes; right panel "Pitch
      curve" with "Time (s)" / "Hz" table, Transform…, Undo, Redo, Save Curve…, Done; its own
      undo. Transform…: list of the 20 repitch transforms, then their parameters with Preview
      (result dashed over the curve) and Apply (one curve-undo step); greyed on a loaded or
      typed curve with "Transforms need a curve extracted from audio.". Pitch-curve process
      parameters: a choice above the curve, "Detected" or a curve from OPEN, stretched to the
      selection; editing it makes the parameter's own copy. Formant rows show a picture in the
      waveform area (formants: time × frequency heat map; snapshot: one dB-over-Hz line), view
      only. Formants Put / Oneform Put become available, picking formant data from OPEN.
      Files: curves save/load as CDP text breakpoints; formant data is not saved. Row
      right-click: curve Rename · Save Curve… · Close; formants Rename · Close; a curve edited
      since its last save asks "Save changes to <name>?" Save / Don't save / Cancel.
      Node window: Extract Pitch (audio → curve); the 20 transforms as curve → curve nodes;
      Extract Formants (audio → formants, pitch/frequency bands); Formant Snapshot (audio →
      snapshot, at a time); Input takes a curve from OPEN or a file; Formants Put / Oneform
      Put get a formant inlet; pitch-curve parameters get a curve inlet like Envelope cables,
      the curve stretched to the input's length; an Output fed a curve or formants adds it to
      OPEN under the source. Cables: pitch curve green, formants mauve, snapshot mauve dashed.
      Nodes show a small graph after render (curve line, formant heat map, snapshot line).
      Also decided: extraction analyses the selection (whole file without one), first channel;
      a loaded curve goes under the active file from its start (with nothing open: a row of
      its own, own time axis); unvoiced frames are gaps in the line with marks on the bottom
      edge (drag up voices, drag to the bottom unvoices; table "—"); while the curve editor is
      open Ctrl+Z / Ctrl+Shift+Z undo the curve, Delete removes the selected point, Esc =
      Done; a node Output fed a curve/formants from a file that isn't open opens that file
      with the result under it; Freeze Snapshot extracts whole-file formants first when the
      file's formants don't cover the cursor; node texts "Extract Pitch", "Extract Formants"
      (Pitch bands / Frequency bands + count), "Formant Snapshot" ("Time (s)"), transforms
      keep catalog titles, inlets "Formants" / "Snapshot" / the parameter's name, cable notes
      "a pitch curve" / "formant data" / "a formant snapshot"; curve transforms only in the
      curve editor's Transform… and the node browser's "Pitch curves" group.
      Formant field (Formants / Oneform Put): a choice of the matching rows (newest of the
      active file first); with none "Extract formants first: Process ▸ Pitch and
      Formants." and Preview/Apply off. Pitch-curve parameter: a drop-down above the curve,
      "Detected" then the curves of the active file and rows of their own. On a curve or
      formant row F2 renames, Delete closes (asks for an edited curve). Catalog has 17 curve
      transforms (not 20 as first said).
      Node browser group renamed "Pitch and Formants" (the three extract nodes, then the
      transforms) (user). Built and checked on Xvfb 2026-12-10: extract → curve row, editor
      (drag, transform Preview dashed / Apply, undo/redo keys, scale that only widens),
      Extract Formants panel → heat map, Freeze Snapshot (with and without existing formants)
      → envelope line, Formants Put picking "voice formants", Psow's drop-down picking a curve;
      node window Extract Pitch → small graph → Output → row in OPEN, Layer Formants' formant
      inlet. Real-CDP tests: extract → Pitch Shift, formants → Formants Put, snapshot →
      Oneform Put, curve inlet → Psow. Fixed on the way: submenu rows found by label (Right
      key / click did nothing), a deadlock in Freeze (data store locked twice), lock order
      buffers → data in the scheduler; Delete in the curve editor never reaches the audio; sets
      still run per item through pitch-curve processes; a 0 Hz (no pitch) point goes back to
      CDP as its NOT_PITCH (-1) and is held, not interpolated; a changed formant pick re-runs
      the preview. Formant axes unlabelled like tui-wave (user).
      Confirmed afterwards (user): node texts "Pitch curve file…", "Bands", "Count", legend
      "Pitch curve" / "Formants" / "Formant snapshot"; editor texts "Transform…", "Load Pitch
      Curve", "Save Curve", filter "Pitch curves", "Close <name>?", "1–12" / "1–256"; a dragged
      point moves in time and Hz; Listen here / Bypass hidden on curve and formant nodes; an
      Output fed a curve or formants always goes to OPEN. Decided: while a curve editor or
      formant picture is open, audio edits are greyed (playback, zoom, navigation, file
      commands still work). Not checked yet: Load/Save Curve, point add/remove, table edits,
      the edited-curve prompts on Close/Quit, F2/Delete/right-click on the new rows, Frequency
      Bands, Oneform Put, Formants Put Apply; in the node window a transform node, a curve cable
      into a parameter, Formants Put rendered, Formant Snapshot, an Input from OPEN or a curve
      file, a file Input that isn't open, a patch save/reopen with the new nodes.
      Build order (advisor 2026-12-10): engine types (PortType/Value Curve, Formants,
      Snapshot) → data store beside BufferStore (parent buffer, start) → editor pitch →
      formants → node window. Keep CDP's binary template on extraction; real-CDP tests for
      extract → transform and formants get → put.
- [x] L. Pitch curves and formants (§14): Extract Pitch Curve, curve table/graph editor with CDP
      transforms (quantise, smooth, vibrato, shift) and its own undo, Load/Save curve; Extract
      Formants (pitch-wise, frequency-wise), Freeze Formant Snapshot at Cursor; Formants Put /
      Oneform Put then become available (they are deferred now)
- [x] M + N built and checked on Xvfb 2026-12-10 (panel, key change saved, shortcuts list). Decided 2026-12-10 (user): File ▸ Settings… (Ctrl+,), a centered panel, one scrolling
      list of sections (mockup in the question): Programs (CDP folder, Praat program "(from
      PATH)", praatAudioTools "(bundled)", each Choose… + "Found" / the reason), Limits (Memory
      limit for opening files MB, Result cache on disk GB), Your own processes (path + Open
      folder, "TOML files here add or replace processes; restart to load them."), View and
      playback (every remembered toggle + Transient threshold), Keys (search; per command
      Change / Reset; "Press a key…", Esc cancels, Backspace removes; taken key: "<key> is used
      by <command>. Move it here?" Move / Cancel; saved as [keybindings] in config.toml).
      Reset to defaults: confirm "Reset all settings? Your current settings are kept in
      config.toml.bak." Reset / Cancel, also the toggles. New program paths: "Restart shinui to
      use the new paths?" Restart / Later (unsaved files asked first). Help ▸ Keyboard
      shortcuts gains a Mouse section and the panel keys, grouped by menu. Recording: a live
      recorder (meter, start/stop, monitoring) later as its own project; Praat's timed Record
      stays in the catalog.
- [x] M. Settings (§21): configuration UI (CDP folder, Praat binary, praatAudioTools folder,
      max_resident_mb, toggles remembered), Reset to defaults, your own processes (§14), key
      reference (exists as Keyboard shortcuts; check it lists every key)
- [x] N. Recording (built 2026-12-10 on its own branch, merged into main 2026-12-10) and the Keys/help reference (done with M). Decided 2026-12-10 (user): recording is a live
      recorder in the editor; Praat's timed Record process stays in the catalog. Recorder
      decisions (2026-12-10, mockups `shinui_recorder_placement_and_meter_options`,
      `shinui_record_panel_labels`):
      - **Place:** a docked Record panel on the right, **stacked above the Process panel**, each
        collapsible. File ▸ "Record…" (Ctrl+Shift+R) under Open and a "● Record" toolbar button after
        Loop (tooltip "Record panel (Ctrl+Shift+R)") show/hide it. While recording the toolbar button is
        red with the elapsed time; closing or collapsing the panel does not stop the take.
      - **Input:** a dropdown of inputs, "System default" first, remembered. Rate (44.1/48/96 kHz)
        and Channels (Mono/Stereo), starting at the device's own format, remembered. With Mono a
        "Source" choice: Left / Right / Mix (default Left).
      - **Arm:** the input opens only after "Arm" (Shift+R toggles it); the meter and monitoring run
        only while armed. Record (R or the button) does nothing until armed. After Stop the input
        stays armed. Closing the panel releases the input unless a take is running.
      - **Meter:** horizontal bar per channel, green/yellow/red zones, peak-hold tick (1.5 s, then
        falls), a clip light per channel that stays lit until clicked, scale −60 −24 −12 −6 0.
      - **Monitor:** a checkbox, off by default, remembered once changed.
      - Greyed on a streamed file and while a curve editor or formant picture is open (panel,
        Arm, Record; user 2026-12-10 after the merge).
      - **Keys:** Ctrl+Shift+R panel (was Ctrl+R; Reverse keeps Ctrl+R, user 2026-12-10 at the merge), Shift+R arm, R start/stop, P pause/resume the take while recording,
        M adds a marker into the take at the recording position. Playback stops when recording
        starts and Play is disabled while recording.
      - **Extras:** Pause/resume; "Stop after" (checkbox off by default, value 1:00.0, remembered,
        counts recorded time); Count-in 0-5 s (0 = off, default off, remembered), shown as a
        countdown with a 30 ms tick each second, the first higher, about −12 dBFS.
      - **Takes:** written to a temp WAV in the cache folder while recording. At start, a leftover
        temp take shows a corner card "Unfinished take found (m:ss)" with Open / Delete.
      - **Record to** (a dropdown under Channels, remembered, default "New buffer"):
        - "New buffer": on Stop the take opens as a new unsaved buffer named "Take N" (skipping
          open names) and becomes active.
        - "Insert at cursor" / "Replace selection": the take goes into the active buffer as one
          undo step and becomes the selection, cursor at its start. Buffer, cursor and selection
          are fixed when Record is pressed. Rate and Channels then follow that buffer and are
          greyed out (PipeWire converts the input). "Replace selection" is greyed out without a
          selection; if it is the remembered choice, Record is disabled and the status reads "No
          selection". If the target buffer was edited or closed during the take, a card
          "Recording finished, but <buffer> was edited/closed" offers "Open as new buffer" /
          "Discard".
        - Status line while recording into a buffer: "Recording into <buffer>".
        - A buffer with more than 2 channels or any rate: record in its exact format; the greyed
          fields show its values ("22.05 kHz", "6 ch").
      - **Menus:** File ▸ "Record…" (Ctrl+Shift+R), "Arm input" (Shift+R), "Start or stop recording"
        (R), under Open. Play's P item reads "Pause or resume (playback or take)".
      - **Quit during a take:** a dialog "A take is recording" with "Stop and keep", "Discard and
        quit", "Cancel"; "Stop and keep" delivers the take, then the usual unsaved-files prompt.
      - **Input lost:** mid-take, the take stops and is delivered, card "Input lost; the take was
        kept (m:ss)". If Arm can't open the input it stays unarmed, status "Can't open <input>".
      - **Process panel while recording:** Apply works; Play preview is disabled like Play.
      - Arm can't be turned off during a take. A take recorded into a buffer that is no longer
        active switches to it. Write failure card: "Recording failed: <reason>" with "Dismiss".
      - **Technical:** capture runs PipeWire's `pw-record` (raw f32 on a pipe) with
        `node.dont-fallback`, so a missing input fails ("Can't open") instead of recording the
        default mic; a "<sink>.monitor" input is captured as the sink with `stream.capture.sink`
        (decided 2026-12-10 after the ALSA route recorded the room mic in a test and couldn't
        open monitors). The input list comes from `pactl -f json list sources`. Takes live in
        `~/.cache/shinui/takes` (not `nodes`, which is evicted); the WAV header is rewritten each
        second for recovery.
      - [x] Built and checked on Xvfb 2026-12-10, null sink only ("Monitor of shinui-tests"):
        new-buffer take (−6 dBFS 440 Hz tone exact, marker), Insert at cursor with count-in 1 and
        Stop after 1.0 s (+1.000 s exactly), Replace selection with Pause (paused time not
        recorded), Undo, the edited-buffer card and Open as new buffer, kill -9 mid-take then the
        recovery card and Open, the quit dialog and Discard and quit, pw-record ends with the app,
        a missing input sends nothing. Not checked: Monitor and the count-in tick by ear, a real
        unplug (input lost card), Mono Left/Right/Mix in the app (unit-tested).
      - Follow-ups: Undo/Redo don't update the editor's selection (any edit, not only takes);
        keys are ignored while a panel field has focus (existing app rule).
      - **Labels:** as in the mockup: Record, Input, System default, Rate, Channels, Source, Left,
        Right, Mix, Record to, New buffer, Insert at cursor, Replace selection, Arm, ● Record, Pause, Stop, Monitor, Count-in "s (0 = off)", Stop after;
        status line "Not armed", "Armed", "Counting in 3", "Recording Take 3 · stops at 1:00.0",
        "Paused"; shortcuts list "Record panel", "Arm input", "Start or stop recording".

### M2. Process browser + parameter forms (editor side)
Decided 2026-12-07:
- Finding processes: a **Processes tab next to Files** in the sidebar (search, recents, tree)
  **plus a Ctrl+K quick-search palette**
- Grouping: **backend, then that tool's own groups** (CDP ▸ Blur…, Praat ▸ Spectral…,
  Airwindows ▸ Filter…)
- Process panel **docked right**: resizable and collapsible
- Auto-preview renders **0.4 s after the last change**; it plays only on request (Play preview
  or Space in the panel), looped. A new render replaces the loop seamlessly
- Jobs list: the mockup wording ('N jobs running' in the status bar, hidden when there are none;
  a 'Jobs' popover; '<process> → <file>' plus '(preview)'; a progress bar; the step label;
  elapsed time; × 'Cancel job'; 'running 2:10, longer than usual')
- Result prompt: a non-blocking corner card that stays until answered (several can stack):
  - '<process> finished, but <file> was edited while it ran.' with 'Open as new buffer' and
    'Discard';
  - variants for a closed buffer and for a different sample rate
- Failures: a card '<process> failed: <reason>' with 'Show details' (the program's full output)
  and 'Dismiss'. The jobs list keeps the failed entry until it is dismissed
- **Script playback is silenced:** praatAudioTools scripts' own `Play` makes no sound; you hear
  results only through shinui

Sub-steps:
- [x] 2a Catalog to the frontend (process list, groups, recents; `process_form` with the
      selection-dependent ranges and defaults from tui-wave, in `engine::forms`)
- [x] 2b Engine jobs to the frontend (failure text in `engine::messages`, tui-wave's wording) (apply/preview/cancel/decide commands; all job events;
      playing a cached preview)
- [x] 2c Jobs list, result and failure cards
- [x] 2d Browser: Processes tab (search, recents, tree) + Ctrl+K palette; Process menu ▸ Browse
- Panel controls (decided 2026-12-07, from the panel mockup):
  - **Numbers:** label and value on top, slider below; log slider for exponential ranges;
    double-click resets; open-ended ranges show only the value field.
  - **Automation:** a small curve in the row, plus a big editor over the waveform, aligned with
    the selection.
  - **Choices:** segmented buttons for up to 4 options, a dropdown for more. **Toggles:**
    checkboxes.
  - **Presets:** a dropdown grouped 'Factory' (the script's) and 'Yours', with Save, Rename and
    Delete for yours.
  - **Apply to** (Selection / New buffer) is remembered globally.
  - Wording: the mockup's, as starting text.
- [x] 2e Process panel: built: numbers/toggles/choices/text/file/folder, notes as group
      headings, factory + your presets, FFT size/overlap, second/extra inputs, image, auto-preview,
      Play preview loop, A/B, Apply to, Apply, recents on Apply, the automation editor (checked
      in the app 2026-12-07: add/drag points, Done, curve thumbnail, preview with a curve).
      Still to do: editors for lists, tables, marker times, bands, crystal data. Decided
      2026-12-07 (mockup `shinui_rare_param_editors_options`):
      - number lists (Praat lists, CDP value lists): draggable bars plus a text field, in sync;
      - time lists and Focus Freeze's a/b markers: markers on the waveform, an overlay like the
        automation editor (click adds, drag moves, double-click removes, click a letter toggles
        a/b); the row shows a count and a small strip;
      - tables: a compact grid in the panel plus an Edit button opening a wide editor over the
        waveform, drawn per table (taps as stems, harmonics as bars, segments as spans);
      - Hilite Band: rows of band (Hz) plus Amp / Ramp / Transpose / Add toggles, "+ band";
      - Crystal Rotate: x/y/z point table plus the envelope in the automation overlay
        (pinned to 0 at both ends); a rotatable 3D view later;
      - curve-only parameters (41) start as a flat curve at the default, no way back to a
        number; CDP's required lists start seeded (times: 4 evenly spaced across the
        selection; values: one entry at the default), so the preview runs at once;
      - wording as in the mockup ("+ row", "+ band", "Edit", Amp/Ramp/Transpose/Add);
      - formant buffers (Formants Put, Oneform Put): deferred to M3's data types; those 4
        processes stay unavailable with a note until then.
      Decided next (2026-12-07):
      - changing the selection stretches every time-based value (curves, time lists, markers,
        table times that are positions in the sound) to the new length, keeping its shape;
      - curves with their own time (Fractal Shape, Rotor Event Envelope, Crystal envelope,
        Pulsed Distort's impulse envelope and contour): the overlay gets its own ruler and a
        Length; the last point's drag changes the length;
      - pitch-track curves (Psow, Pitch Alternate Harmonics / Octave Move, Tweet; 25): on
        opening, CDP's pitch extraction runs on the selection and seeds the curve; the
        preview waits for it;
      - every curve-only parameter starts flat with a one-step bump in the middle (the
        fractals hang on a straight line).
      Checked: the CDP catalog smoke test now takes its values from `engine::forms::form_for`
      (what the panel opens with) and passes for every CDP process.
      - wording: "Detecting pitch…" (status while detecting), "No pitch was found in the
        selection." (row, red), "Needs formant data, which comes with the node window."
        (formant processes; Preview and Apply off);
      - an untouched pitch track is detected again when the selection changes; an edited one
        stretches like other curves.
      - Focus Freeze markers cycle a → b → none (2026-12-07): a plain time ends or starts a
        freeze (stored as `PLAIN_MARK`, a space, written as the bare time). CDP refuses an "a"
        directly followed by a "b"; both are shown red. A new marker after an "a" is plain,
        otherwise "a". Checked in the app: a, plain, b previews.
      Failure reasons (2026-12-07): a CDP or Praat failure's one-line reason is the program's
      own message, "<step>: <message>" (CDP: after its last "ERROR:", boilerplate dropped;
      Praat: "Praat: " + its "Error:" line); the exit code and full output stay in the details.
      Checked in the app 2026-12-07: lists, time lists, Freeze markers, Tap Delay and
      Repeater (grid and wide editor), Hilite Band, Rotor's own-time curve (Length, last-point
      drag), Psow's detected pitch track, Crystal (point grid, red outside the sphere,
      envelope); later the same day also the selection stretch, the formant note, the
      "No pitch" message, Fractal Distort's curve and Tesselate's rows following the inputs.
      M2 cleanups (2026-12-07): toggles sit beside their label again (`.prm` had stacked
      them); the jobs button shows only while something runs (decided: failures have their
      own cards); overlay bars no longer wrap in a narrow window.
      Built 2026-12-07: seeded values (`forms.rs`, `curve_axis`
      catalog field), stretch on selection change, `ListEditor`, `MarkerEditor`, `TableGrid` +
      `TableEditor`, `HiliteBands`, Crystal (point grid + own-time envelope pinned to 0),
      own-time curves (ruler, Length), pitch detection (`engine::pitch`, `detect_pitch`).
      Seeds I chose (tell me if they should differ): own-time curves 1 s long; Crystal four
      points at radius 0.5 and a 0.25 s percussive envelope; a new Freeze marker takes the
      opposite letter of the one before it.
      Hand check (2026-12-07): the panel was pushed off-screen (fixed: `.main` column
      `minmax(0, 1fr)`) and parameters showed "default" (fixed: serde flattens the kind into
      the parameter); controls now show. Preview, A/B and Apply not yet confirmed. Was: parameter editors, presets, destination, Apply, auto-preview, loop,
      A/B (editor designs asked with mockups first)
- [x] 2f Silence Praat script playback: the engine forces every "Play…" toggle off (431 of them)
      and the panel hides them; CDP-engine scripts already have bare `Play` removed. **Known
      gap:** `AI & Adaptive/Bayesian_Drone_Weaver` (and the gui_blocking drawing scripts) call
      `Play` unconditionally — handle when those scripts are worked on
- [x] 2g Praat pictures, multi-page dialogs as pages, drawing toggles. Decided 2026-12-07
      (mockup `shinui_praat_pictures_and_pages_options`): a picture shows as a thumbnail under
      the preview status and opens large over the waveform (Esc closes); previews and Apply
      both draw; pages (hoisted `beginPause` blocks, 101 processes) are collapsible sections,
      closed at first, under the page's own title (the converter records it), else "More
      settings" (numbered when a script has several). Drawing toggles are already shown.
      Built and checked in the app 2026-12-07 (Anti Similarity Spectral Resistance): the
      converter emits `praat_pause_titles` (catalog regenerated at the same submodule commit:
      only those 101 lines changed); `result_picture` returns the cached PNG; `PictureViewer`
      fits, wheel-zooms, drags, Esc closes. Titles drop a leading "<script name> [vX.Y] - "
      (decided 2026-12-07; `trimPageTitle`: the prefix shares a 4+ letter word with the
      process title, or is a short abbreviation like "DCE").
- [x] Process browser for all processes (catalogs: 422 CDP, 510 Praat, 514 Airwindows =
      1446). Search, groups, recents
- [x] Non-modal process panel: every parameter kind from the core (number, choice, toggle,
      text, file/folder, envelope, list/table editors)
- [x] Auto-render preview + loop + A/B; Apply to Selection / New buffer
- [x] Presets (load/save)
- [ ] "Recall last process" (tui-wave's Ctrl+R in the browser; Ctrl+R is Reverse here: key to be asked)
- [x] Praat terminal-only limits removed: full picture output panel, drawing toggles enabled,
      multi-page pause dialogs shown as pages
- [x] Second-input / variadic / photo inputs chosen from open buffers or files

### M2′. Praat drawing scripts (parallel with M2)
- [ ] ~~Pilot: Spectral Painter~~ (2026-12-07: not a drawing script; the excluded
      `Spectral Painter.praat` is v0.2 of `Spectral_Painter.praat` v0.7, already in the
      catalog; stays excluded, the report says why).
- [x] Pilot: **Draw Intensity Envelope** (decided 2026-12-07, mockup
      `shinui_draw_intensity_envelope_options`). The script's Demo-window loop (marked
      `# >>> INPUT LOOP` / `# <<< INPUT LOOP`, as in UPIC, Spatial Trajectory Painter and
      Peephole Montage) is replaced by the points drawn in shinui. Panel: "Gain envelope (dB)"
      (starts flat at 0 dB) and "Pan envelope" (starts off: "off: channel count unchanged"),
      Range dB, Pan law, Prevent clipping, and "Play after Apply" (off; shinui plays the result
      after Apply; Praat's own Play is dropped). Editor: one overlay with both lanes, bar "Gain
      and pan", lanes "Gain (dB)" and "Pan" with L / C / R marks; a click in the Pan lane adds
      the first pan point (pan on), removing the last turns it off; pan snaps to C within 4%
      Built 2026-12-07: catalog `praat_drawing` / `praat_drawn_curve` (converter
      `DRAWING_HOISTS`), `rewrite::rewrite_input_loop` (loop → drawn points, `demo` calls and a
      bare `Play` dropped), `LanesEditor`, "Play after Apply". Real-Praat test passes (stereo,
      left → right, −20 dB dip). Checked in the app: panel, lanes, drawing, preview, Apply with
      Play after Apply. Upstream bug worked around in the entry's `lines_after`: a last pan
      point exactly at the end made the whole pan that value (`Formula (part)` with start =
      end applies to the whole Sound); worth reporting to the author.
      Found on the way (all processes): the panel reloaded its form after every splice, undo
      or redo, resetting every setting; it now reloads only when the buffer id changes (checked
      in the app: Range dB kept through an Apply and two undos).
- [x] UPIC_Draw_Synthesis (decided 2026-12-08, mockup `shinui_upic_draw_synthesis_options`):
      one overlay with the pitch canvas (all arcs, the current one bold with its mass fan),
      the current arc's envelope below ("Envelope (dB), arc N", bottom band "off") and its
      waveform cycle beside ("Waveform, one cycle, arc N"); bar "Arcs" with chips "1 · Mass"
      (menu: realization per arc; a new arc takes the panel's Realization) and "+ arc", up to
      6 (Number_of_arcs leaves the panel, set from the drawing); click adds a vertex, drag
      moves, double-click/Delete removes; starts with one example arc (a gentle rise, the
      script's 3-point waveform, flat 0 dB); a "Play arc" button renders and plays the current
      arc alone; "Keep individual arcs" opens each arc as its own new file after Apply; the
      script's details page appears as "Mass and GENDYN details"; panel row "Drawing" with a
      thumbnail of all arcs.
      Also decided: removing an arc keeps the others' numbers (each arc's voices are seeded
      by its number) and "+ arc" fills the lowest free one; changing Duration_s stretches the
      points' times, Hz are kept (clamped to the range); kept arcs open as "<result name> – arc
      N"; the mass fan is an approximate band (± pitch spread, widening by the glissando
      dispersion; the exact voices come from Praat's seeded RNG); arc colours are the
      script's exact ones; four slices (headless script, editor, Play arc, keep arcs), each
      committed once checked. Measured: 1 arc, 8 s, 12 voices, Stochastic Mass renders in ~3 s.
      Slice 1 done 2026-12-08 (headless): catalog entry via DRAWING_HOISTS (six arc slots of
      pitch/waveform/envelope curves with `{i}` index templates, `arc`/`role`, a `seed`; hidden
      per-arc realizations assigned by `praat_assign`; `count_param` Number_of_arcs set from the
      drawing; `kind = "arcs"`; the details page hoisted with its title fixed; Keep individual
      arcs locked off until slice 4; listed in GENERATORS; description = the script's summary
      line). Real-Praat test with a gap arc passes. In the app: UPIC opens, previews from the
      example arc; its per-arc fields are hidden until the editor (slice 2).
      Slice 2 done 2026-12-08: the arcs editor (`ArcsEditor`), the panel's "Drawing" row with a
      thumbnail, Duration_s stretching and range clamping; confirmed by the user by ear. Tests:
      the output follows the drawing; a second arc is heard; the panel's JSON plans the right
      lines. Slice 3 done 2026-12-10: "Play arc" in the arcs editor's bar renders the panel's
      settings with every other arc emptied (the arc keeps its number, so its voices) and plays
      it; the panel's own preview is untouched; greyed while it renders. Checked on Xvfb (not
      heard: null sink). Slice 4 done 2026-12-10: "Keep individual arcs" (shinui's own
      checkbox under "Play after Apply"; the script's switch stays locked) opens each drawn arc
      as its own new file after Apply, "UPIC Draw Synthesis – arc N" (apply requests can now
      carry a result name). Checked on Xvfb: three files from two arcs; the last arc ends up
      as the active file; the main result is made active again after the arcs (user). UPIC done.
- [x] Spatial_Trajectory_Painter (decided 2026-12-10, user): the script's lanes over the
      waveform plus a small top-view map of the path in a corner. Speaker array: "Position
      (channel)" 1..N (Ring: 1..N+1), marks at each channel. Ambisonic: "Azimuth (°)" with
      Front / Left / Right / Back marks, the shorter way round drawn; "Elevation (°)" optional
      (empty = 0° throughout). Preview plays the script's stereo monitor (ambisonic: cardioids
      from W and Y; speakers: Line left→right, Ring with channel 1 at the front); Apply makes
      the multichannel file. Lanes start still at the front (channel 1 / 0°), elevation off.
      Panel: the script's form (Output representation, Number of channels, Topology, Ambisonic
      order, Draw visualization; fields shown for the chosen representation), its details page
      as "Distance and rendering details" (Distance, Trajectory rotation, Control rate),
      Output_name dropped; row "Trajectory" with a thumbnail opens the editor.
      Notes (user): the first reads "Draw the trajectory over the waveform; these fix the
      output format."; a note after a page's last field now ends that page (general fix).
      Built 2026-12-10: converter entries (DRAWING_HOISTS kind "trajectory", PAUSE_HOISTS with
      Output_name locked), wrap-around lanes and the map in LanesEditor, stereo-monitor gains
      on preview playback (`play_result` mix). Real-Praat test: 8-ch line 1 → 8, 1st-order
      ambiX. Checked on Xvfb: both representations, fields switching, map, wrap, preview.
- [x] Draw_Intensity_Envelope
- [x] Pitch_Contour_Graphic_Score (decided 2026-12-10, user; excluded for now later the same day, score-related): not a drawing script; a paginated
      score picture. Shown in shinui's picture viewer over the waveform with its own page
      browser (Previous / Next, "Page n of N", Export all…, Close): the script runs once with
      its PNG export into a temporary folder and Praat's page browser off. Preview renders and
      shows the score; Apply and "Apply to" hidden. Render_from / Render_to hidden (the
      selection or whole file is scored); Browse_pages, Save_png, Png_folder hidden; Png_dpi
      stays as the export resolution. Export all… writes one PNG per page into a picked
      folder, <file>_score_p01.png… (a single page: <file>_score.png).
      Built 2026-12-10: PAUSE_HOISTS locks (Browse_pages off, Save_png on, Png_folder ".",
      range 0/0), `praat_pages` (runner collects the PNGs) and `praat_pauses_unreachable` (its
      pause code kept as is: one beginPause, three endPause in an if/elsif chain, which the
      block rewrite cut through), pages in the result cache, the viewer's page browser and
      Export all…. Real-Praat test: PNG pages. Checked on Xvfb: panel, Preview → thumbnail →
      viewer, Page 1 of 2 / 2 of 2. Not checked: Export all… (the GTK folder dialog ignores
      synthetic input on Xvfb). Error title "Export all" (user).
- [x] praat-audiotools bumped 6e1dc09 -> 5ad9315 (user, 2026-12-11). GUI scripts are no longer
      excluded (user: "one of the major points of going GUI was to stop excluding GUI scripts"):
      a script whose only problem is Praat's GUI (pause, editor, Demo window, file/folder
      dialog), or whose hoist broke after an upstream change, is offered as "Open in Praat" and
      listed in the generated docs/praat-review-queue.md; the review aims to make every one
      native, Open in Praat only where native can't work. Open in Praat runs a py/ script's
      venv-rewritten copy. TinySOL_Retrieval excluded entirely (needs the TinySOL database).
      DDSP scripts wait for ddsp/gin (user). Upstream chain_7 no longer matches Kotoński's form
      (12 args vs 14), so that preset is not regenerated. Seven changed scripts pass a
      real-Praat run (Stochastic Caesura, Polyphonic Improviser, CallResponse, LatentRelocation,
      SelfAttentionLatent, SpectralPermute, TemporalElasticity). Found: Praat's GUI asks
      permission (trust window) before a script started this way writes a file or runs a
      command; decided: left to the user, shinui changes nothing (user, 2026-12-11).
- [x] rodio 0.22 -> 0.23 (no code changes) and symphonia 0.5.5 -> 0.6 (import code ported:
      probe/default_track(TrackType::Audio)/make_audio_decoder/copy_to_vecs_planar,
      next_packet Ok(None) ends the stream) (user, 2026-12-11). Tests pass, FLAC/AIFF import
      included. Playback not heard (null sink).
- [x] mp3lame-encoder 0.2 -> 0.3 (mp3lame-sys 0.2, LAME 4.0 bundled; no code changes; LAME
      still LGPL-2+, THIRD_PARTY_NOTICES unchanged) (user, 2026-12-11). MP3 export tests pass.
- [ ] solid-js 2 migration: assessed 2026-12-11; waits until lucide-solid supports Solid 2, then
      planned in (user, 2026-12-11).
      Source: https://docs.solidjs.com/migration/from-solid-1 (no v2.0.0 release notes upstream).
      Blockers: lucide-solid 1.90 supports only solid-js 1.x (used in 11 files: icons would need
      another source or a Solid 2 release of it); vite-plugin-solid is replaced by
      @solidjs/vite-plugin. What shinui would have to change (frontend: 36 files, ~11,200
      lines):
      - imports: solid-js/web -> @solidjs/web, solid-js/store merged into solid-js (5 files);
        tsconfig jsxImportSource @solidjs/web.
      - classList is a compile error (68 uses in 23 files) -> object/array form of class.
      - store setters: path form `setValues(i, reconcile(v))` -> draft callbacks (about 20 calls
        in ProcessPanel, store use in 3 files; reconcile in 2, produce in 1).
      - effects: createEffect(fn) -> createEffect(compute, effect) (10 files); on(...) removed
        (13 uses in 28 files' worth of imports) -> dependencies in the compute phase; effect
        onCleanup -> returned cleanup; onMount -> onSettled (13 files).
      - <Index> -> <For keyed={false}> (4 files); createResource -> async createMemo + <Loading>
        (1 file).
      - timing: writes are staged until the next microtask (a read right after a setter sees the
        old value) and writes inside component bodies/memos are rejected in dev: the riskiest
        part, needs a careful pass over every panel and the node window.
      Plan if done: (1) wait for / pick an icon source that supports Solid 2, (2) switch the
      build to @solidjs/vite-plugin and imports, (3) mechanical rewrites (classList, Index,
      onMount), (4) effects and stores file by file, (5) full Xvfb pass of every panel, editor
      and the node window. Estimate: a few days of work; nothing gained for users right now.
- [ ] praatAudioTools CDP/ scripts (decided 2026-12-11, user; LOWEST priority, after all the
      priority / major work): exclude CDP_Chain_1-3 and
      CDP_Composition_1-3 and rebuild them as shinui presets (format still to ask: node-window
      patch or chain preset); keep Intensity_Driven_Temporal_Walk, Spectral_Anticipation,
      Spectral_Hysteresis (Praat analysis driving CDP). Exclude only once the presets exist.
- [x] gui_blocking review, one script at a time (started 2026-12-10, user):
  The user answers quickly in this review and will refine while testing (2026-12-10): these
  decisions are provisional.
  Keep `docs/TEST-CHECKLIST.md` current: the user wants the full list of features to test
  (2026-12-10).
  Keep `docs/REVIEW-EXCLUSIONS.md` current too: every script or part of one this review leaves
  out (user, 2026-12-10). A process with no settings shows no preset bar (user, 2026-12-10).
  - [x] `Analysis/CHORD DETECTION.praat` (decided 2026-12-10): an analysis writing a TextGrid
        (tier 1 chord segments, tier 2 per-frame pitch classes) and an Info report; blocked only
        by its optional TextGrid editor, locked off and hidden. Preview runs it and shows the
        chords dashed on the waveform plus a collapsible "Report" section (the Info text);
        the button reads "Add chord markers" and adds one marker per segment start, named by
        chord, as one undo step; "Apply to" hidden; tier 2 not turned into markers.
        Built 2026-12-10 (general, for other analyses): catalog `praat_textgrid_tier`,
        `praat_report`, `praat_apply_label`; the driver saves the last TextGrid, the runner
        reads the tier and keeps the Info text; result marks/report in the cache;
        `result_findings`, `add_result_markers`. Converter: a PAUSE_HOISTS entry with
        `no_pauses` only locks fields. Real-Praat test: a C major triad → "C…". Checked on
        Xvfb: C / F / G found, Report, markers added and undoable. Its error dialog is titled
        by the button ("Add chord markers").
  - [x] `Analysis/Chladni_Resonance_Lab.praat` (decided 2026-12-10): an interactive real-time
        Demo-window lab with no audio result; opened in Praat's own window. The panel shows its
        form, then one button "Open in Praat" (no preview, no Apply); it starts `praat
        --new-send` with the selection (whole file without one) as its Sound, or none when no
        file is open. The user is fine with Praat's own windows when a script needs them.
        Built: catalog `praat_open_in_praat` (GUI_BLOCKING_OVERRIDES `open_in_praat`), a GUI
        driver, `open_in_praat` (its files under the cache's praat-open, removed after a day).
        Checked on Xvfb: the lab opens in Sound mode on the selection.
  - [x] `Analysis/Formant_to_MusicXML_Chord_Converter.praat` (decided 2026-12-10): new audio
        (formant chords resynthesised) always into a new file; the MusicXML score of the last
        render is saved with a "Save MusicXML…" button in the panel (default
        <file>_formant_chords.xml); Write_MusicXML_file and Keep_MusicXML_Strings hidden (the run
        writes the score into its own folder).
        Built: `chooseWriteFile$` answered like a folder chooser (a name in the run's folder),
        catalog `praat_side_file`, the runner keeps the file as the result's sidecar,
        `save_result_side_file`. Real-Praat test: score-partwise MusicXML. Checked on Xvfb:
        the button and New buffer only (the save dialog itself not driven on Xvfb).
  - [x] `Analysis/Pitch_Loop_Finder.praat` (decided 2026-12-10): as CHORD DETECTION, "Add loop
        markers" adds a marker at each "Loop N" and "Repeat N" start (tiers 1 and 2, in time
        order); dashed preview; Report; editor locked off. The older "Pitch Loop Finder.praat"
        (v0.3) is left out as superseded. `praat_textgrid_tier` became `praat_textgrid_tiers`.
        Real-Praat test: a phrase played three times → Loop / Repeat. Not driven on Xvfb (same
        panel as CHORD DETECTION).
  - [x] `Analysis/Scala_Scale_Auralizer.praat` (decided 2026-12-10): shinui bundles .scl files
        written by us from step sizes / ratios (no licence question): 12, 19, 22, 31 EDO; 5-limit
        12-tone just, Pythagorean 12; 7-limit ji_7, Partch 43. One "Scale" drop-down replaces
        Scale_source and Curated_scale: bundled scales, then the user's loaded ones
        (remembered across sessions), then "Load .scl…". A/B compare mode gets a second
        drop-down "Compare with" (same list), shown only in that mode. The script's library
        search pages and "Reuse last scale" are not used. Result: a new file; runs with no
        file open.
        Names: 12-EDO · 19-EDO · 22-EDO · 31-EDO · Just 5-limit (12) · Pythagorean (12) ·
        Just 7-limit (7) · Partch 43 (also each file's description line, which the script shows
        as the scale's name). Loaded files show their name without .scl; "Remove from list"
        under "Load .scl…" removes the selected loaded one. Defaults: Scale Just 5-limit (12),
        Compare with 12-EDO. Ratios (P): Just 5-limit 1/1 16/15 9/8 6/5 5/4 4/3 45/32 3/2 8/5
        5/3 9/5 15/8; Pythagorean with 729/512; ji_7 and Partch 43 from the Scala archive's
        ratio sets. Built: `ParamKind::ScalaScale`, `model::scala` (files in
        crates/shinui-core/resources/scl), `praat_stage_as` (file copied into the run folder,
        its `chooseReadFile$` answered with ./name), `shown_when`, `replace_with` and
        `ZERO_INPUTS` in the converter, `ScalaPicker.tsx` (loaded list in localStorage).
        Real-Praat test: Partch 43 renders; A/B with 12-EDO vs 31-EDO differs. Checked on Xvfb:
        drop-down, Compare with in A/B only, preview and Apply with no file open. Not checked:
        Load .scl… (dialog), Remove from list, a missing loaded file dropping off.
        Decided after: both notes removed, heading "Scale source" → "Scale", Mode option shown
        as "A/B compare (this scale vs Compare with)" (`option_labels`, display only; the
        script still gets its own text). Checked on Xvfb.
  - [x] `Analysis/Sonic_Syntax.praat` (decided 2026-12-10): as CHORD DETECTION, "Add phrase
        markers" adds a marker at each "Phrase N" start; dashed preview; Report; editor locked
        off, Create_TextGrid locked on, Output_tier_name hidden. Extract_segments_as_sounds kept:
        while on, the button reads "Add markers and open phrases" and also opens each phrase as
        <file>_phrase<N>; the source file stays active (phrases open behind it, `holdFocus`).
        Built: `praat_extra_sounds` / `praat_apply_label_extra`, driver option `extra_sounds`
        (Sounds whose name contains "_phrase", saved as extra_<k>.wav), the result is an
        AudioSet when any come back, `{n}` in a result name. Real-Praat test (Manual mode):
        phrases as marks and one Sound per phrase. Checked on Xvfb. Note: the script's Fully
        Adaptive mode found no pauses in a synthetic test signal (Manual did); try it on real
        speech or music.
  - [x] `Analysis/Universal_Audio_IO.praat`: left out, shinui's own Open, Save As and Export
        cover it (user, 2026-12-10); in NEVER_PLANNED. Batch folder conversion could come later
        as a shinui feature of its own.
  - [x] `Generative & Synthesis/Audiovisual_Sonification.praat` and `Ikeda_audiovisual.praat`
        (decided 2026-12-10): as Chladni, one "Open in Praat" button, no file needed. The first
        has no form, so its setup page opens in Praat; the second's form fields are in shinui's
        panel (user OK'd). Converter: an `open_in_praat` script may read no Sound. Checked on
        Xvfb: both open in Praat; Ikeda gets the panel's values. Found and fixed: Open in Praat
        never reaped Praat, so after Praat quit its pid.txt named a zombie and the next open
        failed with "Cannot send message"; the child is now waited for on a thread.
        Not checked: a full animation run with sound.
  - [x] `Spatial & Surround/Spatial_Dramaturgy_Composer.praat` (decided 2026-12-10): both detail
        pages in the panel (Show details hidden, locked on; restored 2026-12-14, see below); "Draw" dramaturgy is drawn in
        shinui's curve editor over the waveform (0 calm … 1 maximal), starting as the script's
        arch scaled to the selection, shown only in Draw mode; result always a new file. The
        Mapping rows always show the current strategy's lines and follow Spatial strategy /
        Archetype (Auto picks by archetype in Archetype mode); editing a row selects Custom
        mapping. Built: drawing `anchors` (region without INPUT LOOP markers, through the line
        after the deleted pause page), `seed_relative`, `shown_when` on drawn curves,
        `praat_linked_rows` read from the script's `strategy` / `autoStrategy` procedures by the
        converter. Real-Praat test: quad from Archetype; Draw mode stereo; a calm and a maximal
        curve differ. Checked on Xvfb: pages, rows follow Archetype (Ascent → Vertical Drama),
        editing → Custom mapping, the curve row and editor in Draw mode.
        Decided after: the Draw option shows as "Draw (a curve over the waveform)"
        (`option_labels`; the script still gets its own text).
  - [x] `Time & Granular/Peephole_montage.praat` (decided 2026-12-11): native. shinui's markers in
        the selection (or the file) are the peepholes, handed to the script as its starting
        PointProcess, and its Demo session is skipped (commit at once). Settings in the panel
        under the script's v0.3 names (Window_length, Asymmetric_windows, Pre_length,
        Post_length, Fade_type, Fade_duration, Transition_mode, Transition_amount, Montage_style,
        UN_random_stereo_flip, UN_pitch_bias_range, Microscope_time_factor,
        Microscope_preserve_pitch, Microscope_downmix_stereo, Output_gain_handling, Peak_target),
        ranges from the Demo steppers, defaults from the script; style-specific rows shown only
        when they apply; Random_seed, 0 = a new seed every run. No markers: "Needs at least one
        marker. Add markers with M." with Preview/Apply greyed. Result: a new file.
        Built: `praat_marker_input` (markers ride on AudioValue, in the input key only for a graph
        that reads them; the run stages marks.txt; the driver builds a PointProcess and selects
        it with the Sound), DRAWING_HOISTS `assigns` (panel rows assigned where the Demo loop
        stood; assigned rows show in the panel when a process has no drawn curves), toggles in
        `praat_assign` and `shown_when`, "Play after Apply" only for drawings with curves.
        Real-Praat test: 4 marks ≈ 2 s, 2 marks ≈ 1 s, Window_length 0.25 halves it. Checked on
        Xvfb: shortfall note, rows by style, markers → preview, Apply → new file. The script's
        note now reads "Peepholes are the markers in the selection (or the whole file without
        one)." (user, 2026-12-11).
  - [x] `Time & Granular/Stochastic_Composer.praat` (decided 2026-12-11): native panel, shinui does
        the work (the script is not run; `native_panel = "stochastic_composer"`), kept under
        Praat · Time & Granular. Layout and texts as the mockup: Corpus + Choose…, "n recordings ·
        m skipped"; Solo / Against the selection; candidate with ▶ Candidate / Local / Global /
        Composition, ■ Stop, "Auto-audition:" Local/Global; Accept / Reject / Undo last;
        "Composition · n recordings · total"; Transition_gap_ms, Edge_fade_ms, Random_seed,
        New_voice_name; "Finish → new file" (Stochastic_Composition_<name>, _2… if taken) and
        "New session" beside it. Session kept while shinui runs; Finish or New session clears
        it. Ableton Live Bridge left out. Rules from the script: folder's own files (not
        subfolders), highest rate, stereo if any file is, proposals avoid the rejected and the
        last accepted, gap = silence, edge fade raised cosine ≤ half. Built:
        `model::stochastic`, `sc_*` commands, StochasticPanel.tsx; auditions play through the
        Browse audition player. Tests: proposal rules, conform, fades, a real folder session.
        Checked on Xvfb: the panel before a session (the GTK folder dialog can't be driven).
        Decided after (user, 2026-12-11): Choose… stays disabled while recordings are accepted
        (New session first); WAV/FLAC/AIFF only for now (others listed as skipped).
  - [x] `Analysis/Recursive WAV opener.praat`: left out, shinui's Open and BROWSE cover it (user,
        2026-12-11); in NEVER_PLANNED.
  - [x] `Analysis/Spectral_Inharmonicity_Analyzer.praat` (decided 2026-12-11): String / General /
        Bell Analysis: Preview runs the analysis, Report section + picture, no Apply. Bell
        Synthesis / Resynthesis: a "Bell synthesis" page shown only in that mode, with the
        script's "Standards" button (resets the page), Save_WAV hidden; Apply → new file. Bell
        analysis options page shown only in Bell Analysis mode (Bell_options_dialog locked on; restored 2026-12-14: the page shows in Bell Analysis with the toggle ticked).
        Export_files and Output_directory kept (folder picker; empty = home folder, as the
        script's "default"). Built: `block_shown_when`, `praat_apply_when`, `praat_page_reset`;
        a page heading hides when none of its rows show; notes before a page's first row open
        that page (they had shown at the end of the previous page); a folder field's empty
        default no longer fails planning. Real-Praat test: String report; Bell synthesis 4–8 s.
        Checked on Xvfb: no Apply in String mode, the page + Standards + Apply in Bell Synthesis,
        Apply → new file.
        Decided after: Play preview and A/B hidden in analysis-only modes, Space too (user).
  - [x] `Dynamics & Envelope/Gestural_Correspondence.praat` and `Gestural_Interplay.praat` (decided
        2026-12-11): the ";"-separated folder fields become folder lists ("Add folder…", each
        folder with ×, joined by ";"; Interplay's voices 2-4, A first); an empty list greys
        Preview/Apply with "Add a folder for Corpus A." / "Add a folder for Corpus B." / "Add at
        least 2 voice folders."; the settings pages always in the panel, their toggles hidden (restored 2026-12-14);
        Interplay keeps Export_files with a folder picker, and with it on and no folder: "Choose an
        export folder, or turn Export_files off." Generators: no input, a new file.
        Also decided: Interplay's cache rows and Validation folder hidden (each run is a fresh
        Praat); Create_voice_Sounds kept, the mix "Gestural Interplay" and voices "Gestural
        Interplay – voice A", "– voice B"…; notes reworded: "Folders per corpus: add one or
        more.", "SOURCES: 2-4 folders, one per voice (Voice A first)", "Export folder (used
        when Export_files is on)". Built: `ParamKind::FolderList`, `required_when`,
        `praat_extra_label` (main result + extras with item names, kept in the cache),
        hoist keys `folder_lists`, `folder_rows`, `required_when`, `replace_notes`. Real-Praat
        test: Correspondence stereo from two folders; Interplay mix + one Sound per voice.
        Checked on Xvfb: the folder lists, the three notes greying Preview/Apply. Not checked:
        adding folders (the GTK folder dialog can't be driven).
        Decided after: Interplay ends on the mix after opening the voice files (user).
  - [x] `Generative & Synthesis/Kotoński_FSM_Event_Generator.praat` v2.0.2 (decided 2026-12-11):
        its four pages each shown only when its engine runs (Legacy: Preset 4-6 or profile
        Legacy; Etude/Micro/AELA by Preset), Creative-extension rows only with that profile,
        Advanced_settings hidden (restored 2026-12-14); the Legacy page filled from the chosen preset and updated when
        it changes, editing a row switches Preset to Custom; runs with nothing open, Sound_source
        "Selected Sound object" uses the active file's selection, and with no file open: "Open a
        file to use as source."; Research_report kept, shown in the Report section.
        Built: `shown_any` (groups of choice conditions), hoist keys `block_shown_any` /
        `row_shown_any`, `praat_input_when` (`ProcessDef::reads_audio_with`; Apply and the
        driver take the selection only in that mode); the Legacy page follows the script's
        own preset menu (Internal Preset; editing a row switches to Custom), with a
        PRESET_COVERAGE_EXEMPT note for Microstructures' conditional profile switch; the old
        v1.x hoist entry removed. Found and fixed (all Praat processes): choosing a factory
        preset set choice rows one option too far (the script numbers options from 1).
        Real-Praat test: Etude with nothing open, Sparse with its page values, Selected Sound
        object with a sound. Checked on Xvfb: Etude page by default, Legacy page with Sparse
        (values incl. Transition logic Cycle), the source note. Noticed: Ctrl+K search does not
        match "kotonski" for "Kotoński" (accents not folded); decided: the process search (Ctrl+K
        and the PROCESSES filter) ignores accents (user, 2026-12-11).
  - [x] `py/Bolero_Delay_Machine.praat` (decided 2026-12-11): native, offline only ("Selected
        Sound"); Live – microphone and the two device utilities left out. Built step by step
        (15 pages, 3 the converter can't read yet, dialogs during the run); page rules and the
        mid-run dialogs asked as they come up.
        Flow map (2026-12-11): pages 0-10 before the run, 11 (plan review), 13 (duration
        conflict) and 14 (Fixed Duration overrun) after the Python plan and before the render;
        12 is check-audio only. Decided (user, 2026-12-11):
        - Compositional_preset and Playback_preset fill the rows they set (main form and pages,
          read from the script); editing such a row switches to Manual / Custom; page 0 (the
          review) dropped.
        - Advanced page always available with its Standards button, Advanced_settings hidden (restored 2026-12-14: the page shows with Advanced_settings or Playback_preset Custom; "Open the repetitions as files" moved to the main rows);
          live-only rows hidden (Sample_rate, Session_minutes, Feedback_protection,
          Calibration_sound; also Input_device, Output_device, Live_prospective_duration_s).
        - Save_performance / Save_folder replaced by a toggle "Open the repetitions as files":
          each repetition opens as its own new file beside the result.
        - Continuous delay settings the architecture doesn't support: the script's warning as a
          note in the panel, Apply greyed until changed; nothing changed automatically.
        - Duration conflict: a panel row "If the duration conflicts": Natural completion /
          Fixed, allow completion / Fixed, truncate (default Natural completion), shown with
          Match Source or Fit to Target; the Report says when it applied.
        - If_returns_exceed_the_window without "Ask": Allow completion (default) / Truncate.
        - The plan review renders without asking; its text goes to the Report.
        - Trust: Praat's askForTrust() crashes headless; Preview/Apply in shinui counts as
          granting Bolero trust, in shinui's run copy only (user's Praat setting untouched).
        - Process, Temporal Organization, Offline Composition and the continuous-delay pages
          (5, 7-10) shown when they apply, as the script decides, with their Standards buttons.
        Step 1 built (2026-12-11): `praat_source_edits` (trust = 1, plan review to the Info
        window, the duration conflict's text and choice to the Info window), page 0 answered with
        its seeds, pages 1-5, 7-10 and 12 hoisted with show rules (`block_shown_any`,
        `row_shown_any`), duplicate rows on a page merged, live rows hidden, the conflict row
        labelled "If the duration conflicts" (`label`), If_returns_exceed_the_window without
        "Ask" (`praat_option_values`), `praat_page_resets`. Real-Praat test: an offline render.
        Step 2-3 built: row labels, several pages' Standards; `praat_preset_menus` computed by
        the converter from the script (cp_* defaults and blocks, the x = cp_x copies, the
        presetRow$ playback table); choosing an option fills its rows, editing a covered row
        switches the menu to Manual / Custom, Standards resets a page to what the presets give;
        the rows the script fills itself got Manual / Faithful values as defaults. Checked on
        Xvfb: Competing Memories → Playback Undercurrent, Range_s 37, Interval_s 11.3; editing
        Range_s → Manual.
        Step 4 built: `praat_conflicts` (the script's "settings not supported" page as a panel
        note in its own words, "(now …)" = the current option; Apply greyed). Fixed: the plan
        review edit had swallowed `if .c = 1`, so a continuous delay stopped with "Cancelled at
        the review"; notes after a page's last field are marked `after` in the catalog and end
        that page (the Offline composition note had shown on the next page). Real-Praat test
        also renders a continuous delay (Independent Delays).
        Step 5 built (2026-12-12): "Open the repetitions as files" (end of the Advanced page;
        `extra_rows` now go after their page's last row) sets save_performance 3 into the run
        folder; the repetitions Sound is split per channel (`praat_extra_split_channels`), named
        "<result> – repetition 1…" (user kept the app's naming). The driver now takes the main
        result as the last Sound that is not an extra (the render, not the repetitions). Main
        note reworded to "…you can change them below." (user). Checked on Xvfb: 6 repetitions
        open beside the stereo result.
  - [x] Score-related scripts are excluded for now, by decision (user, 2026-12-10: "mark score
        stuff as excluded for now by decision"): OM_Score_Transformer, Pitch_Contour_Graphic_Score
        and Formant_to_MusicXML_Chord_Converter, in NEVER_PLANNED. Their hoist entries, the
        machinery they added (pages, side files, save-file dialogs) and their real-Praat tests
        (marked ignored) stay for when they come back.
- [x] `py/CorpusMosaic.praat` (decided 2026-12-12): native. The detail dialog is a "Preset
      parameters" page always in the panel (restored 2026-12-14: shows with Edit_preset_parameters or Preset Custom), filled by the preset (Edit_preset_parameters locked
      on); Corpus_folder a required row ("Choose a corpus folder.", `required_when` with an
      empty toggle = always); trust granted in the run copy; Stereo_comparison opens
      "<result> – comparison" beside the mono mosaic (extras keyed by a choice: on past its first
      option; one extra gets no letter; the driver's main result is the last non-extra Sound).
      The converter now reads presets compared by label (`preset$ = "Balanced"`): 12 more
      processes' Preset menus fill rows (user: all 13). librosa installed in the venv.
      Real-Praat test with a corpus of tones.
- [x] `py/Corpus_Concatenative_Codec.praat` (decided 2026-12-12): native. Each mode's pages show
      in that mode; Match preset fills page 2 (editing switches to Custom; `preset_menus` from an
      `if match_preset = N` chain). Build and Draw read no file (`praat_input_any`; the engine's
      arity and the graph's inlet follow the mode). Build runs from Apply with no preview and
      shows the Report, status "Building corpus…" / "● Corpus built" (`praat_run_only`; the
      script makes a placeholder Sound). Draw's Demo window is a curve on its own time axis
      (`own_time`, editor with second marks; Draw duration s scales it); Contour file is a file
      picker opening in the saved-contours folder (`pick_dir`). Required rows by condition
      (`required_if`, only while shown): corpus folder in Build, stems folder while exporting,
      contour file. Tail and Layers grey Apply on more than one channel (`praat_mono_when`).
      Voices open beside the mix, numbered by their Praat name ("voice 2"; with Separate voices
      voice 1 is the result); no source copy. The corpus lives in
      `~/.config/shinui/praat/praat-prefs/corpus` (`{praat_state}` in source edits; each run's
      Praat prefs folder is temporary). PyTorch (CPU), encodec and DAC installed in the venv.
      Real-Praat test with the mock codec (build, match, draw, layers).
      Follow-ups (asked 2026-12-12): the Draw contour is saved only when an Apply delivers the
      result (`praat_kept_file`: the run writes it to its own folder and names it in
      `kept_name.txt`; the engine writes the result's sidecar to `SideOutputs::keep_path` on
      delivery, also when the Apply reuses the cached preview); "Play after Apply" only while the
      curve row is shown. The mode-dependent input fix also makes Kotoński's "Selected Sound
      object" applicable (the engine refused it before); engine test for both.
- [x] `py/Envelope_Editor.praat` (decided 2026-12-13): native. Its Tk window's four lanes (Pan,
      Pitch (st), Intensity (dB), Filter (Hz)) are curves in shinui's lane editor over the
      waveform, flat at neutral, with the script's value labels as marks; the Filter lane on a
      log scale (new `log` on a drawn curve, also in the thumbnail). The run copy writes the points
      as the script's JSON where it launched the GUI, renders one pass and ends (the Keep dialog's
      loop is cut by a source edit); its temp files go to the run's folder. Apply to selection or
      new buffer as usual (the result is stereo). Real-Praat test: centre, pan right, +12 st,
      filter's high-pass end.
- [x] `py/FluidEventFields.praat` (decided 2026-12-13): native. The four Custom pages show only
      with Preset Custom (script's titles and Custom defaults); named presets as in the script;
      the Info summary is the Report; temp files in the run's folder. Real-Praat test: a preset,
      and Custom with a Field-page change.
- [x] `py/GranularNavigationEngine.praat` (decided 2026-12-13): native, runs with nothing open
      (new hoist key `input_none`; the result is a new file). Folder a required row ("Choose a
      folder of audio files."; its blank-field note dropped); Spatial_preset fills Width and
      Inertia (editing switches to Custom; its Custom-only note dropped); the Info summary is the
      Report; temp files in the run's folder. Real-Praat test with a folder of tones.
- [x] `py/LatentSTFTDecoder.praat` (decided 2026-12-13): native. The Details page shows while
      Edit details is ticked or either character menu is Custom, as in the script (`shown_any`
      now reads toggles); Processing character and STFT character each fill their rows on the
      page (`preset_menus` takes a list); the Info summary is the Report; temp files in the
      run's folder. A hidden page no longer leaves its section headings in the panel.
      Real-Praat test: a hidden page is not read, a shown one is.
- [x] `py/MatterGestureBridge.praat` (decided 2026-12-13): native. The Matter file is a
      required file row at the top ("Choose a Matter sound file."; new hoist key
      `file_choosers` answers the script's chooseReadFile$); file rows now filter by their
      declared types (Matter: wav/flac/aif/aiff/ogg; Corpus's Contour file: txt), with "All
      files" as the second choice. Preset is the panel's preset menu (Factory). The More options
      page shows while More options is ticked. Reuse cache keeps the Matter library in
      praat-prefs/matter_gesture_bridge (the engine writes it beside its log, which moved there
      too); other temp files in the run's folder; the Info summary is the Report. Real-Praat
      test: a render from a Matter file, a row change, the cache file.
- [x] `py/PlayMultichannel.praat` (decided 2026-12-13): a panel process that plays the
      selection with all its channels on a chosen sound card. Device row lists the cards live
      (`praat_audio_devices` runs the script's helper with `--devices-tsv`; ParamDef
      `audio_devices`), "System default" first, keeps its last value (a gone device plays on
      System default). Apply plays ("Playing…" / "● Played"), reads Stop while playing; no
      file, no time limit, never served from the cache (`praat_uncached`); its result is a
      short silence. The dialog's "Sound: …" line shown above the rows (`praat_sound_line`);
      the rows are plain rows, no page (`praat_pages_as_rows`); the log is the Report.
      Stopping any Praat run now kills its process group: the Python player outlived Praat
      before. Five Python-script tests now use the checkout's plugin, not one installed in the
      user's Praat folder. Real-Praat test (silence): an unknown device → system default, a
      listed device by its key, Stop ends the player.
- [x] `py/Rhythmic_Imprinting.praat` (decided 2026-12-13): native, all three workflows.
      Existing Sound A reads the selection and the Second input (whole file; ProcessDef
      `praat_second_input_any`, the input count 0/1/2 from `mode_input_count`), Driver_A_is
      reads "The selection" / "The second input"; Generate + imprint reads the selection;
      Generate only reads nothing. Results open as new files. The generate dialog is a page
      shown with Generate, titled "Generate: <model>" (a "{Row}" in a page title is that
      choice's option), with its Standards button. Rows a workflow does not read are hidden
      (new hoist key `form_shown_any`). Existing Sound A with Imprint off greys Apply with the
      script's message (conflict notes now read toggles; an empty header adds no line).
      Compare all three opens three files under the script's names, Hybrid first
      (`praat_extra_names_verbatim`, `main_name.txt`; `extra_sounds` with no toggle = always);
      a kept generated rhythm opens beside the result. The inputs are renamed in Praat to
      their file names (`praat_name_inputs`, the name rides on AudioValue and in the cache
      key). The figure always shows (`praat_always_picture`, so the 240 s drawing limit).
      The Info summary is the Report. Play_result and Export_diagnostic_data hidden off; the
      anchor Table left out. Engine cache in praat-prefs/ri_cache; temp files in the run's
      folder. Real-Praat tests: the three workflows, both Driver_A_is choices, Compare; the
      engine test checks the three file names and the missing Second input error.
- [x] Default internal preset fills its rows on open (decided 2026-12-13): `forms::form_for`
      puts the default preset's values into the rows it sets, so the panel shows what runs
      ("Preset: Default" returns to them). 20 scripts opened with plain defaults that their
      default preset overrode at run time (Rhythmic Imprinting's Pulse Lock,
      Ray_Tracing_Room_Acoustics, Delay_Array, Reich_Generator, Tanh …). Test over the catalog.
- [x] `py/SelfReflectiveFeedback.praat` (decided 2026-12-13): native. The pause after
      Default_iter is a Next_action row under Default_iter, answered before the run: "Continue
      automatically (no more pauses)" or "Stop — keep current result" ("Iterate once more" left
      out: without a pause it is Continue); its heading reworded "After Default_iter
      iterations". New hoist keys `move_rows` (a page row among the form rows) and
      `row_limits` (Max_iter 1–20, Default_iter 1–20, Tolerance 0.005–0.20, the script's
      clamps). Result opens as a new file; Play_after_each_iter hidden off; Debug kept; the
      Info text is the Report; temp files in the run's folder. Real-Praat test: Stop ends at
      Default_iter, Continue runs on, Canon returns four channels.
- [x] `py/VoidMosaic.praat` (decided 2026-12-13): native, like GranularNavigationEngine. Runs
      with nothing open; Corpus_folder is a required folder row ("Choose a corpus folder.", no
      dialog during the run; the note "(Leave blank to pick a folder with a dialog)" dropped);
      its Preset is the panel's preset menu (the rows open with Standard Mosaic's values);
      Draw_visualization shows the picture; Play_result hidden off; the Info summary is the
      Report; temp files in the run's folder; the result opens as a new file. Real-Praat test:
      a folder of tones renders a 10 s stereo mosaic with its picture.
- [x] `py/Wave_Gesture_Path_Performer.praat` (decided 2026-12-13): native, one take per Apply.
      No preview; the button reads "Record take" (`RunOnly.button`), the countdown starts at
      once (the "get ready / Start" prompt answered Start), the status reads "Recording take…"
      with the helper's latest "Take 1: …" line (`praat_live_log`: the runner reads the log in
      the run's folder and reports it as the job's progress), Stop while recording, no time
      limit; when ready, "● Take recorded" and the take opens as a new file named after the
      process (`RunOnly.opens`, `open_result`), played by shinui while Auto_play is on
      (`RunOnly.play_toggle`; Praat's own Play removed). "Record another take?" answered Stop.
      The Folder a required row ("Choose a corpus folder."); runs with nothing open. The
      prompt's "Tilt = sound path | Pan gesture = timbral-path scrub | Roll = volume" kept as a
      note after the rows; the other two prompt comments dropped. Figure always; the Info text
      is the Report; handshake files in the run's folder. mido 1.3.3 and python-rtmidi 1.5.8
      installed in the venv. A process that reads no audio now keeps its rows when the active
      file changes (all generators, GranularNavigationEngine, VoidMosaic). Real-Praat test with
      a virtual MIDI port standing in for the ring; engine test for opening a cached result.
      Review queue now empty.
- [x] Afterwards: review the other 26 `gui_blocking` scripts and the locked "advanced
      settings" toggles (2026-12-14). The 26 were all covered by the review above (none is
      excluded as `gui_blocking` any more). The toggles: every one of the 90 page toggles
      (Advanced_settings, Show parameters, Edit_details …; TinySOL's is in an excluded script)
      is a row again with the script's own default, and each page shows exactly when the
      script would open it (user: restore every toggle, the six decided earlier too; follow
      the script's own conditions). The converter's `lock_on` is now `page_toggles`: a page
      under a plain `if toggle` gets "while ticked", added to any condition it had; 14
      scripts carry `page_shown_any` written from their guards ("toggle or Custom preset",
      Bolero's Playback_preset 6 / Offline_duration, Stereo_Mixer's "more than 4 inputs" via
      `@inputs`, HierarchicalRecomposition's "not Custom"); any other guard is a converter
      error. A page toggle is never a drawing switch (`praat_page_toggle`). Bolero's "Open
      the repetitions as files" moved to the main rows (`praat_app_row`, value through
      `{row:Name}` in a source edit). Sweep `SHINUI_PRAAT_PAGES_SMOKE=1`: every one with
      toggles off and on. Ticking a page toggle opens the pages it brings in (user,
      2026-12-14).

### M2″. Full praatAudioTools coverage (user, 2026-12-07)
The user wants **everything the author ships** to be usable from shinui. That includes the
Max/MSP integration (`Max-MSP/`: `.amxd` devices, packaged zips, a Windows `PraatPlugin.vst3`,
CI build kits), the Ableton/Live bridge scripts (`Vector Chain/Send_to_Ableton`,
`Clean_Ableton_Bridge`, `py/Live_Lab`), and every script that is excluded today (56; see
`docs/praat-excluded-scripts.md`).
- [ ] Survey: what each Max/MSP and Live piece does, and what it needs from a host (Max
      runtime, Ableton, a DAW). Then ask the user what "included in shinui" should mean for
      each (launch, bridge, embed, or document)
- [ ] **Every excluded script gets implemented** (user, 2026-12-07), whatever the reason it is
      excluded today. Each one gets the scaffold it needs and convenient shinui editors, so users
      never see Praat's outdated UI patterns but still reach every feature the scripts need:
  - `gui_blocking` (31): shinui canvases and dialogs replace Praat editors, pause windows and
    demo windows (M2′ does the drawing ones first)
  - `folder_chooser`, `hardcoded_path`: real file and folder pickers; rewrite hardcoded paths
  - `out_of_scope` (Python deps: pandas, PySide6, matplotlib, ddsp, basic_pitch, mediapipe…):
    venv management in shinui (install on demand); Qt/matplotlib windows replaced by shinui views
  - `never_planned` (batch/folder I/O, HRIR library, webcam control, VST hosting, corpus maps):
    folder-in/folder-out nodes, a managed HRIR library, a camera input, a plugin host panel
  - `not_a_sound_process` (Ableton bridge, Live Lab): covered with the Max/MSP and Live survey above
  - `broken_upstream`: fix or report upstream, then include
  - Order and per-script UI decisions are asked one script at a time

### M3. Node window
**Not tied to tui-wave (user, 2026-12-07):** the node window should be as free, modern and
convenient as possible. Everything tui-wave left out of chains becomes a first-class node or
cable type, including data kinds that were excluded: pitch and formant curves (`IoKind::Curve`,
formant buffers), grouped multi-input processes, sets of results (glob outputs, per-item runs),
images (Photo sonification), breakpoint/envelope data, and the non-audio outputs some
praatAudioTools scripts write (pictures, MusicXML, text). Which types and how they look: asked at
M3 design time.

Order (user, 2026-12-08): M3 now ("Go nodes"); after the nodes are done, M1′ (editor features
inherited conceptually from tui-wave). UPIC slices 3-4 wait.
Provisional choices for slice 1 (the questions went unanswered; built as recommended, to be
confirmed when the user sees it): slices = 1) window, canvas, Input / process / Mixer / Output
nodes, cables, inspector, Render, Listen here; 2) patch save/load; 3) Analyse/Resynthesise and
spectral cables; 4) the tui-wave chain importer; 5) new data types. Rendering = on Render, plus
automatic for the node being listened to. Adding nodes = drag from the browser, or double-click
the canvas for a search at the pointer. Opening = Window ▸ Node window, Ctrl+Shift+N. Layout =
the approved mockup (`Patcher.dc.html` in the "shinui mockups" artifact).

Decided 2026-12-08: a node's curves, markers and time lists draw against 0-100 % of the node's
input (the engine's normalised curves; with a rendered input its waveform shows behind and seconds
appear as a hint). Slice 1's inspector edits numbers, toggles, choices, lists, text and files;
time-based kinds run with their starting values (thumbnail shown) and become editable in slice 3.
Wording: window title "Nodes — Untitled patch"; jobs list "Patch: Untitled patch"; a result
opened as a new file "<input file> – patch"; undo after replacing a selection "Patch: Untitled
patch". Plan (advisor): the patch DTO lives in shinui-core (serde, keeps node ids, carries the
envelope bank; slice 2's file format reuses it); one `graph_check` command returns ports, errors,
warnings, outlet types and cache status; the parameter list is extracted from ProcessPanel in its
own commit first; the patch is stashed (not lost on hot reload or closing the window).
Decided 2026-12-08 (before the window): problem messages as listed: "Inlet 2 isn't connected.",
"This inlet already has a cable.", "This cable carries spectral data; the inlet takes audio." (and
audio → spectral, a set → a single input), "The cables go round in a loop.", "Needs at least 3
inputs; 2 are connected.", "This process isn't in the catalog.", "This process can't run in a
patch yet.", "Several results can't replace one selection. Send them to a new buffer.", "Both
inputs must be analysed with the same FFT settings (1024 × 3 and 2048 × 3).", "This node can't be
bypassed: what comes in differs from what goes out.", "The input's file isn't open.", "Add an
Output node to render."; warning from the mockup. A new patch starts as Input (current file's
selection) → Output (new buffer). Input: Source = an open file, Range = "Selection" / "Whole
file"; Output: To = "New buffer" / "Replace selection" / "File…". Removing: select + Delete or
Backspace, or drag a cable's end off onto empty canvas; Ctrl+Z undoes. Catalog process cards show
no values (title, thumbnail, status); Input, Output, Analyse and Mixer cards keep the mockup's
lines. Mixer: always one free inlet. Analyse, Resynthesise and spectral processes are in slice 1.
Canvas: wheel zooms at the pointer, dragging empty canvas pans, Shift+drag box-selects. With
nothing selected the inspector shows the hint "Select a node to edit it. Double-click the canvas to
add a process." and a patch summary (name, node count, what needs rendering, each Output with its
Render button). The node being listened at gets a headphones badge; its button reads "Stop
listening".
Revised 2026-12-08 after the user tried it (supersedes "no values on cards" and the full
inspector): a node shows its first 10 visible settings inside it (hidden ones skipped; Praat's
extra pages after the main ones); with more than 10, an "Edit all" button in the header opens a
floating, movable, scrollable panel beside the node with every setting and page (Esc or × closes).
Nodes whose result is audio keep an empty waveform box until their first render (no size jump); node waveforms are green (#a6e3a1). Nodes are 260 px wide, text inside 13 px, titles 14 px, bars 26 px; titles wrap as far as they need (never cut; user, 2026-12-08). Numbers are
bar fields everywhere (the process panel too): name and value in one bar filled to the value, drag
sideways to change, Shift for fine, double-click to type, Ctrl+click resets to the default; with no range the bar is empty and a drag
moves by the step (or 1 % of the value), Shift 10× finer. Inside nodes: on/off as checkbox rows,
choices as one-line dropdowns, curves/lists/tables/markers as thumbnails. The inspector stays, slim:
status, Listen here, Bypass, Re-render, and the patch summary when nothing is selected. Input,
Output and Analyse settings move into their nodes.
App font (decided 2026-12-08): Inter for the whole app, not system-ui, which on the user's desktop
maps to TeX Gyre Heros (their fontconfig) and loses strokes at small sizes in WebKitGTK.
Choices and cut text (decided 2026-12-08): shinui's own dropdown (`src/ChoiceField.tsx`, in the app
font; GTK's native <select> used the system font) everywhere, nodes, Edit all and the process
panel; its open list wraps long options, scrolls, and shows the presets' Factory / Yours headings.
Nothing is cut with "…": a bar's name wraps and the bar grows; a choice row puts the dropdown under
its name when both don't fit; segmented buttons wrap their text.
- [ ] Slice 1: the window, canvas, nodes, cables, inspector, Render, Listen here
  - [x] Headless part (2026-12-08): `engine::patch` (serde `Patch`, keeps the window's node ids,
        bad cables reported and left out), `Engine::check` (ports, errors, warnings, keys, cache
        status; missing inputs left out, not fatal), input snapshot and keying shared with
        `render_in` (`snapshot_and_key`); a node with an empty inlet gets no key. Tauri commands
        `graph_check` and `render_patch` return problems as codes (`unknownProcess`,
        `typeMismatch`, `missingInput`, `cycle`, …); their wording is still to be asked.
        Previews now carry their node.
  - [x] Parameter list extracted from ProcessPanel into `src/ParamList.tsx` (own commit, checked
        in the editor 2026-12-08: numbers, automation, notes, choices, toggles, pages, lanes, arcs)
  - [x] Checked end to end 2026-12-08 on a virtual display (Xvfb): cables by drag, a cable onto a
        taken inlet replaces it, Listen here renders and plays the node (Cached · size, waveform,
        headphones badge), Render opens "<input> – patch" in the editor. Fixed on the way: free
        inlets refused drops (a global `.empty` style), drops now found by pointer position.
        Mixer checked the same way: inputs 1–3 cable in, a free inlet (and its Branch settings)
        appears after the last connected one and goes when that cable is pulled; the free inlet
        is the window's only (the engine gets the inlets up to the last connected one), so the
        Mixer no longer reports "Inlet 3 isn't connected." and renders.
  - [x] Second window, canvas, nodes, cables, inspector, Render, Listen here, stash — written
        2026-12-08 (`src/nodes/`: NodeWindow.tsx, model.ts, nodes.css; Window ▸ Node window,
        Ctrl+Shift+N; backend `node_process_def`, `cache_usage`, `clear_cache`, `forget_result`,
        `result_bytes`, `result_peaks`); not yet checked in the app. Decided after: Re-roll
        waits until the engine uses a node's seed; problem notes show on hover and for the
        selected node or cable; a cable dropped on a taken inlet replaces the one there.
- [x] Automation and envelopes (decided 2026-12-08, user; built and checked on Xvfb the same day): spectral processes stay explicit
      (Analyse / Resynthesise placed by hand) but are clearly marked by colour only: port and cable colours (port labels and "spectral → spectral"
      header notes were tried and removed at the user's request); in the browser spectral processes are peach with a
      "spectral" badge (search results too). Node rows: every automatable setting is in the node
      (any number), each with a yellow envelope inlet on its row; non-automatable ones top the
      node up to 10 rows, the rest go to Edit all (which lists everything in the original order,
      automated settings marked). An envelope (0–1) driving a setting sweeps a range set on the
      receiving setting: the bar shows the curve and "min → max" (starting at the full range),
      ends editable, Ctrl+click toggles invert. Envelope module (Utility): curve drawn in the node
      (click adds, drag moves, double-click removes) plus a larger floating editor; time is 0–100 %
      of the input it drives. ∿ on a setting automates it inside the node, same display.
      Built: Envelope module (Utility, starts as a 0→1 ramp (confirmed), larger editor behind an icon button with the tooltip "Open larger editor" (confirmed), yellow outlet and cables, "Envelope"
      in the legend), envelope inlets on automatable rows, cabled settings shown as curve +
      "min → max" (drag or double-click an end, Ctrl+click inverts, click opens an own curve's
      editor), ∿ inside nodes (own curve, starts flat at the value), larger curve editor with the
      driven node's input waveform behind; saved in patch files (module points, cable `param`,
      own curves in the bank, EnvelopeRef with the value to return to). Only CDP marks settings
      automatable (622); Praat and Airwindows have none, so their nodes have no envelope inlets.
- Decided 2026-12-08 (user): previewing in the node window: "Play preview" / "Stop preview" in
  the top bar next to Render (plays what reaches the selected Output, else the first one,
  looped, re-rendering as you edit); a headphones button in every node's header (not the
  Envelope) toggles Listen here; Output nodes have Listen here in the inspector too. Render with
  a "Replace selection" Output whose Input has no file stops with "The input's file isn't open."
- Decided 2026-12-08 (user): a cable dropped on an inlet of the other kind (audio ↔ spectral)
  asks "Insert Analyse?" / "Insert Resynthesise?" (Insert / Cancel; Enter, Esc) in a small popup
  placed in free space (the cable's middle, else beside the target node); Insert puts the node
  midway, wired both sides. Nothing is cut anywhere, node titles included. Free inlets are rings in their kind's colour
  (blue audio, peach spectral, yellow envelope).
- Decided 2026-12-08 (user): no "Inlet n isn't connected." notice; Edit all and the other
  floating panels fit the visible canvas and scroll.
- [x] Time-based settings in nodes, slice 3 (2026-12-08; checked on Xvfb with Stutter, Tap Delay,
      Fractal Distort): engine `ParamValue::RelativeTimes { value, column }` (times as fractions of
      the node's input, projected at run time like bank curves; `plan_param` projects it too if
      it ever gets there); `node_form` gives starting values with times as fractions (time lists,
      `focus freeze` markers, tables with a time column come wrapped). In nodes: time lists and
      markers as a lane over 0–100 % with the input's waveform behind (click adds, drag moves,
      double-click removes, a click on a marker cycles a → b → none) plus a larger editor; a
      table's time column keeps its header and shows "%" after each value (user's choice); curve-only settings over the input's time become
      curves of their own (shown like automated settings, editor on click); curve-only settings
      with their own time are edited in place (their own length kept) plus the larger editor.
      Finished the same day (checked on Xvfb): Praat drawn lanes (Draw Intensity Envelope) drawn
      in place in the node over 0–100 % (held outside their ends, an optional lane off until a
      click turns it on) plus the larger editor; UPIC's arcs as the "Drawing" thumbnail opening
      the arcs editor in a floating panel (Render applies and listens at the node, Cancel puts
      the arcs back; rendered from a node); a setting whose range scales with the input
      (Distmore's Output Duration) as % of the input. Nodes from before slice 3 keep their
      seconds and the old display.
- [x] Patch file format (save/load), slice 2 (2026-12-08): `*.shinui-patch` (JSON, `format`,
      `version` 1, nodes/edges/envelopes/view; Inputs by file path, a result with no file saved
      without a source plus the warning "Input <n> uses a result that isn't saved as a file; it's
      saved without a source."). Node window has a File / Edit menu bar (New patch, Open patch…,
      Save, Save as…, Close window; Undo, Redo, Delete, Select all) and top-bar New / Open… / Save;
      Ctrl+N/O/S, Ctrl+Shift+S, Ctrl+W, Ctrl+A. Name = file name (top bar, window title "Nodes —
      <name>", jobs "Patch: <name>"), unsaved changes = a dot. New/Open with unsaved changes ask
      "Save changes to “<name>”?" (Save / Don't save / Cancel); a fresh starter patch counts as
      unchanged until edited (confirmed by the user). Opening asks about files that aren't open
      ("This patch uses files that aren't open:" + list, Open files / Leave unassigned) and the
      editor lists files opened that way. Dialogs start in the last folder used (first time: the
      first Input file's folder, else home). Errors: "Can't open patch" / "Can't save patch",
      "<file> isn't a shinui patch.", "<file> was saved by a newer shinui.". Checked on Xvfb.
- [x] Importer for tui-wave chain presets + vector-chain presets (with explicit conversion nodes),
      slice 4 (2026-12-08): `engine::import::chain_to_patch` follows tui-wave's run rules (one
      Analyse/Resynthesise per run of adjacent ana→ana steps, cut where a From branch reads a
      member; a pair for a lone spectral step, an Analyse per input of a dual_ana step; FFT
      1024 × 3; two-input = arriving signal + branches[0]; variadic = arriving + branches;
      Mixer/Crossfade = branches only; Tap/Buffer/From sources; generators take no input; output
      from the chain, new buffer when forced). Tests: the 13 shipped Vector Chains import as valid
      graphs; the user's 17 tui-wave chains too (checked once). Window: File ▸ Import tui-wave
      chain…, chain list panel, Envelope modules for bank curves, main Input on the active file,
      patch named after the chain until saved. Checked on Xvfb (test-saved imported and rendered).
      Decided 2026-12-08 (user): File ▸ Import tui-wave chain… opens a floating panel "Import
      tui-wave chain" with sections "Your chains" (~/.config/tui-wave/cdp_chains) and "Vector Chain
      presets" (docs/vector-chain-presets), rows = name + "N steps", a click imports (replacing
      the patch, with the unsaved prompt), Esc or × closes. Shared bank curves become Envelope
      modules cabled into every setting that used them (ranges kept). The main Input takes the
      active file's selection; inputs of branches that used a picked file start unassigned.
      Layout: left to right, each branch on its own row below its step. The imported patch is
      named after the chain until saved (Save suggests "<chain>.shinui-patch").
- [x] Node window UI (second Tauri window): canvas, browser, inspector, listen-at-node,
      bypass, re-roll, cache status
- [ ] Hands-on review with the user → iterate on the interface (the user may want tidier
      cable routing later)
- [x] Node window feedback (user, 2026-12-15), decided with mockups the same day:
  - Right-click a process node: Edit all…, Help (F1), Bypass (B), Delete node (Del), Duplicate
    (Ctrl+D), Listen here, Disconnect all.
  - Help: a floating panel like Edit all with the process's full description, then each setting
    with its own description.
  - Right-click a setting's envelope inlet: Create envelope (an Envelope node left of the node,
    cabled in, flat at the setting's current value), Draw its own curve, Disconnect.
  - Ports and envelope inlets: 16 px dots with a 26 px hit area (were 10 px / 8 px).
  - The 8 utility nodes (Input, Output, Analyse, Resynthesise, Envelope, Picture, Mixer,
    Crossfade) as chips in the toolbar row after Save, coloured by output type, no label;
    tooltip "Drag onto the canvas, or click to add"; click adds in the middle of the view. The
    sidebar keeps its Utility group too.
    The toolbar wraps onto a second line when the window is too narrow (decided the same day).
- [x] Port menus (user, 2026-12-16): right-click a picture outlet ▸ Add picture node (a Picture
  node right of the source, cabled to the outlet; another one even if it already feeds one);
  right-click Output's inlet ▸ Add mixer (a Mixer left of Output; what fed Output goes into the
  Mixer's first inlet). Only that one item per menu; sentence case. A right-press on a port no
  longer starts or picks up a cable.
- [x] Drop a palette node on a port (user, 2026-12-16): from the toolbar chips or the sidebar,
  dropped on a port it fits, it is patched there. On an outlet: right of the node, cabled from
  it, as a branch (the outlet's cables stay). On an inlet: left of the node, feeding it; what fed
  the inlet goes into the new node's first fitting inlet, or is left unconnected when it can't.
  Audio ↔ spectral gets Analyse / Resynthesise in between without asking. Picture outlets take
  the Picture chip, envelope inlets the Envelope chip. A fitting port lights up (white ring)
  during the drag. One undo step. Chip clicks unchanged.
- [x] Fixed (user report, 2026-12-16): a Mixer's gain rows stopped following drags once it grew a
  third inlet; ParamList kept the value list from before (it now reads the current one).
- [x] install.sh (user, 2026-12-20), macOS and Linux, asks before each step: submodules (and
  the praatAudioTools pin, PINNED_COMMIT, which update-upstream.sh edits here), Rust, the Tauri
  system libraries (Linux) or Xcode tools (macOS), Bun else npm, Praat, CDP (build CDP8 from
  source into ~/cdp, use a folder, or skip), the Python venv with tui-wave's tiers, then the
  build (gentle: nice, half the cores, 6 GB cap with systemd; --fast lifts it). Linux: link in
  ~/.local/bin + menu entry; macOS: shinui.app in ~/Applications. Options --yes, --dry-run,
  --no-build, --rebuild, --fast, --uninstall. Checked on Linux (dry run, real run, re-run skip,
  uninstall dry run); not yet on a Mac, and the CDP source build not yet run.
  - [ ] SETUP_HINT (praat/runner.rs) still tells users to run tui-wave's setup.sh.
  - [x] Themes step (user, 2026-12-21): makes ~/.config/shinui/themes and copies
    everforest-dark.toml (never over a file). With ~/.config/noctalia, asks (--yes answers) to
    copy the template and append [theme.templates.user.shinui] to Noctalia's config.toml,
    after a backup (config.toml.bak-shinui); if the result doesn't parse as TOML, the backup
    goes back. Uninstall keeps the folder.
- [x] Delete and patch through (user, 2026-12-20): Shift+Del, node right-click menu (under
  Delete node) and Edit menu. The selected nodes go; what fed them is cabled to what they fed,
  through chains of selected nodes. A Mixer downstream takes every source in new inlets; other
  inlets take the first. Audio ↔ spectral gets Analyse / Resynthesise in between, silently.
  One undo step.
- [x] Arrange (user, 2026-12-20): Flow left to right, Flow top to bottom, Tidy in place; in
  Edit ▸ Arrange, the empty canvas's right-click menu (flat) and an Arrange button after the
  chips. The selection (2+ nodes) or else the whole patch. Columns/rows by signal depth, 60 px
  gaps, ordered to cut crossings; Envelopes left of the node they drive, Pictures right of their
  source. Tidy: 20 px grid, line up within 40 px, overlaps pushed down. One undo step.
- [x] Cable routing (user, 2026-12-21; redone 2026-12-23, src/nodes/route.ts): cables go around
  nodes, never behind them; the cable being dragged too. View ▸ Orthogonal cables (off by
  default, localStorage) picks one of two separate routers:
  - off: free curves, in three steps. (1) Each cable's way: a plain S, else past the node corners,
    the shortest with few turns and crossings. (2) Two cables that cross twice swap the stretch
    between. (3) All are relaxed like springy wires (`relax`): stiffness evens out the bends,
    nodes push to 22 px (10 px always), cables beside each other to 13 px. User's pictures of
    2026-12-23: no sharp corners, hooks or extra bends; cables cross clearly or stay apart. While
    a node is dragged, cables it doesn't touch keep their curves; all are laid out on release.
  - on: right angles, 8 px bends. Shortest path on a grid of lines 16 px outside each node and
    halfway between them, with costs for bends (70) and crossings (60); a run on another
    outlet's port line costs 4×. Then cables along each other are spread 8 px apart (user), less in
    narrow gaps, each pair on the sides where they cross least. Cables of one outlet run side
    by side, no shared trunk (user). Lanes stay 16 px from the nodes, clear of the port circles
    (user, 2026-12-23), closer only in narrow gaps.
  Time per layout, right angles: 2 ms at 10 nodes / 14 cables, 14 ms at 50 / 70. Curves: 4-15 ms
  in patches of 8-12 cables, 0.2-0.7 s at 50 / 70 with long cables; a drag step there 25 ms.
- [x] Zooming out keeps proportions (user, 2026-12-23): below 100 % the canvas is a scale()
  transform, since WebKit draws no text under 9 px with CSS zoom; from 100 % up still CSS zoom.
- [x] New nodes find free space (user, 2026-12-23, src/nodes/place.ts): every node shinui places
  itself (port menus, port drops, inserted Analyse / Resynthesise / Mix Multichannel to Stereo,
  toolbar chips) goes to the free spot nearest to the wanted one, 40 px from all nodes, not
  behind the port it belongs to. It is measured first, hidden, since its size is known only
  once drawn. Nothing else moves; the canvas pans just far enough to show it. Before, every node
  counted as 200 px tall and Create envelope didn't look at all.
- [x] Drop on a cabled outlet (user, 2026-12-21): the new node goes in between on every cable of
  that outlet it can feed (Analyse / Resynthesise added where needed; a cable it can't feed
  stays). Canvas nodes too: one node, or selected nodes forming one chain, with no cable to the
  rest of the patch (envelopes driving its settings may stay), dropped on any port, cabled or
  not, patches in like a palette drop and moves beside the target. The dot lights up while
  dragging. One undo step with the move.
- [x] Node window status line (user, 2026-12-21): the node count, need render, Active and the
  render messages moved from the toolbar to a 28 px status line at the bottom, so the toolbar
  keeps its height. Messages stay until the next render.
- [x] Binary releases (user, 2026-12-21): .github/workflows/release.yml. Tag v* → draft
  release; workflow_dispatch → artifacts only. Linux x86_64 (ubuntu-22.04; tar.gz + AppImage),
  macOS arm64 (macos-15) and x86_64 (macos-15-intel), tar.gz + dmg, unsigned. Version from the
  tag. CDP8 at 28bc42c built in CI (scripts/build-cdp.sh; no CMAKE_BUILD_TYPE, since CDP8 adds
  -stdlib=libc++ for Release, which GCC rejects; install.sh had the same fault) and included,
  with its source tarball on the release. scripts/package-release.sh makes each archive:
  app, cdp/, install.sh (scripts/install-release.sh), install-common.sh (shared with
  install.sh), themes, Vector Chain presets, licenses (CDP8, LAME), SOURCE.md.
  scripts/install-shinui.sh is the one-line installer. The app finds the praatAudioTools
  scripts and the presets in ~/.local/share/shinui (config::data_home). Tested here: CDP build,
  packaging, the archive's install.sh (install, re-run, uninstall). Not yet run on GitHub or a
  Mac.
  v0.1.0 published 2026-12-21 (all three builds pass on GitHub). First Mac test: the app
  could not find Praat, see the v0.1.1 entry. Later the same day (user): v0.1.0 unpublished,
  its draft and the v0.1.1 run deleted (tags v0.1.0 and v0.1.1 kept), v0.1.2 published
  with everything below.
- [x] Windows open maximized (user, 2026-12-21): both windows, all systems; after that each
  reopens at its last size and place (tauri-plugin-window-state).
- [x] praat-audiotools bump fddec51 → f09e8a8 (user, 2026-12-21): upstream deleted 22 scripts
  (followed, user) and added 12; 525 included, 34 excluded. 5 new scripts are Open in Praat
  (docs/praat-review-queue.md). Python group 68 → 67. Not yet run through Praat. The bump
  script's copy into tui-wave's chain folder was pointed at a scratch folder.
- [x] v0.1.1, Praat on a Mac (user, 2026-12-21): an app opened from Finder has no
  /opt/homebrew/bin on its PATH, and install.sh set praat_bin only when Terminal found no
  `praat`, so a Homebrew Praat was never found. install-common.sh now always writes Praat's
  full path on a Mac (the .app binary, else `command -v praat`) when praat_bin is empty;
  praat_bin_for on macOS tries /opt/homebrew/bin, /usr/local/bin, /Applications and
  ~/Applications when `praat` is not on the app's PATH.
- [x] Update check (user, 2026-12-21): Help ▸ Check for updates, and a check at start at most
  once a day (localStorage shinui.updateLast; errors silent at start). Release builds
  (SHINUI_RELEASE set in release.yml) compare versions with the latest GitHub release; source
  builds check whether the release tag is in HEAD's history (git fetch of that one tag).
  A newer one → "shinui X is out · Update" in the editor's status line; Update writes
  ~/.local/share/shinui/update.sh and opens a terminal for it (macOS: Terminal.app via
  osascript; Linux: $TERMINAL, x-terminal-emulator, then foot, kitty, alacritty, wezterm,
  ghostty, gnome-terminal, konsole, xfce4-terminal, xterm): the one-liner, or `git pull
  --ff-only && ./install.sh`; shinui keeps running. Settings ▸ Updates ▸ "Check for updates
  at start", on by default (localStorage shinui.checkUpdates). curl does the HTTP. The
  heading "Updates" in Settings was my choice. Not tested: the terminal launch, a Mac.
- [x] scripts/update-upstream.sh (user, 2026-12-22): one local command for new praatAudioTools
  and Airwindows versions (`praat` or `airwindows` for one of them); replaces bump-praat.sh and
  no longer writes to tui-wave's folder. Moves the submodules, regenerates the catalogs, pins and
  presets, lists what changed (upstream_changes.py), runs the Rust tests, then each new or changed
  Praat script once, silently; scripts with a window are listed. Deletions are followed and
  listed. Never commits. Replayed over fddec51 → f09e8a8: 7 scripts run, 5 listed.
- [x] Airwindows 91b3343 → 5f121f3 with it: 514 → 518 (Meltdown, PurestConsole4, TapeDustFix;
  BezEQ4, documented upstream now). 1030 Rust tests pass. ConsoleR, Dynamics4 and MidBump are not
  documented upstream yet, so the catalog leaves them out.
- [x] The two left-out praatAudioTools scripts are in (user, 2026-12-22), 525 → 527. Relational
  Gesture Diffusion: corpus folder required, runs with nothing open, a marker per gesture in the
  new file, separate gestures under the script's names; previews leave the export rows out
  (`praat_apply_only_rows`), so only Apply writes into the output folder (user). Interactive Vocal Tract
  Lab: opens only from Open lab (`praat_run_only`), each sound sent back opens as a file, the
  selection is sent only with Initial_source "Selected Sound", closing it ends the run as
  cancelled (`cancelled.txt` in the run's folder). praat-parselmouth joined the installer's Qt
  group (~290 MB).
- [x] Tests (2026-12-22): "forgets a setting after restart" was the harness: it killed WebKit
  before it had written localStorage. `remembered` waits 1.5 s before closing.
- [x] v0.1.3, panels that stayed open (user, 2026-12-22): after dragging a point in the node
  window's larger curve editor, × threw Solid's "Stale read from <Show>" and the panel stayed
  on screen, dead. src/Show.tsx replaces Solid's Show in both windows (a function child keeps
  the last value until it is removed); import Show from there, not from solid-js.
- [x] Output ▸ Length (user, 2026-12-21): Same as source / Source + N s / Exactly N s
  (0–600 s, 0.1 s steps; seconds start at 5, my value). Plus and Exactly put silence after
  every audio Input upstream (engine `NodeKind::PadSilence`, added by `Graph::pad_for_lengths`
  at patch → graph, never saved; with several Outputs the longest padding wins); Exactly then
  pads or cuts the result at delivery. Every destination. Patch files: `length` on Output.
- [x] Number bar drags (user, 2026-12-21): a bar without a range (4,544 of 4,628 Praat
  settings) drags at a hundredth of its default per pixel (a default of 0: ten steps; whole
  numbers at least 0.1), rounded to that resolution; Shift 10× finer. Pointer lock once a drag
  passes 3 px, so it goes on past the screen's edge. Ranged bars unchanged.
- [x] Themes (user, 2026-12-21, after Godoist; docs/THEMES.md): View ▸ Theme in both windows,
  hover previews in both windows, click keeps (config.toml `theme`), closing goes back. shinui
  (today's colours) + Godoist's 19 presets (Catppuccin full palettes; the tideui ones mixed
  from their 8 colours). Theme files ~/.config/shinui/themes/NAME.toml with 20 role keys (11
  required; left-out hues are shinui's, made readable), "(file)" in the menu, errors in the
  editor's status line. The folder is watched (notify) and SIGUSR2 reloads (signal-hook).
  Examples: docs/themes/everforest-dark.toml, docs/themes/noctalia.toml (Noctalia template).
  The heatmap waveform keeps its own colours. Picture backgrounds stay white (Praat draws on
  white).
- [x] No audio inlet on the processes that never read their Sound (user, 2026-12-17): Bayesian
  Drone Weaver, OT Corpus Concatenator, Timbral Similarity Browser, Sound atom composer,
  Spectral Gesture Forge, Spectral Noise Shaping, Semantic timbre retrieval, Acoustic Pedagogy
  (converter `ZERO_INPUTS`). Found by reading each script: they select only objects they make or
  load. In the editor they run with no file open. A saved or stashed patch with a cable into
  one opens without it, quietly (decided).
- [x] Fixed (user report, 2026-12-17): Bayesian Drone Weaver with an empty Folder crashed Praat
  ("exited with no exit code (killed?)"): a blank folder falls back to `chooseFolder$`, which
  segfaults under `--run`. tui-wave blocked every empty folder row; shinui never did. The 10
  rows that reach a dialog are now required, with the note "Choose a folder for <row>."
  (decided): Bayesian Drone Weaver, Gesture-Based Hard Quantization, KL Divergence (both
  corpora), OT Corpus Concatenator, Timbral Similarity Browser, Sound atom composer, Spectral
  Noise Shaping, Spectral Gesture Forge (its row says "optional" but blank always opens the
  dialog), and OT Grammar Learning only in Pair-corpus mode. The editor greys Apply with the
  note; the engine refuses the run with the same note, so the node window shows it in the
  error box and Praat never starts.
  - [ ] Ask: the other 8 folder rows (output folders, IRCAM tool folders, Semantic timbre
        retrieval's corpus) still run when empty.
- [x] Fixed (user report, 2026-12-17): pictures showed only the node's name. The PNGs were fine;
  `blob:` URLs don't load in this webview (WebKitGTK under `tauri://`), so every `<img>` showed
  its alt text. The Picture node, the process panel picture and the score-page viewer now use
  `data:` URLs (user's choice).
- [x] Fixed (user report, 2026-12-17): Oneform Put failed with "INVALID DATA" when its analysis
  was not at FFT size 1024; Extract Formants and Formant Snapshot always analysed at 1024, and
  CDP refuses formant data from a different window size. They now take the FFT size and overlap
  of the Analyse node behind the Put they feed (user: match automatically); default 1024 when
  there is none. When the Puts it feeds disagree, the formant node fails with "This node feeds
  Put nodes analysed at different FFT sizes (512 and 1024). Set their Analyse nodes to the same
  size, or use one formant node per size." (user, 2026-12-17). They still read only the first
  channel of a stereo input.
- [x] Fixed (user report, 2026-12-17): Praat scripts left work folders and files in `~`
  (`AudioTools_CellularEnsemble_*`, `temp_latpbind_*`, `AudioTools_CDP_work`…; 97 found, moved to
  the trash). Praat 7 on Linux answers `temporaryDirectory$` with the home folder and ignores
  TMPDIR. Every script that reads it now runs as a copy with it pointed at
  `~/.cache/shinui/praat-tmp/<run>` (disk, not the /tmp tmpfs; user's choice), deleted when the
  run ends, stopped or failed; the CDP engine's work folder moves with it. Open in Praat
  does the same with `tmp` inside its own folder (`praat-open/<stamp>`, deleted after a day;
  user, 2026-12-17). None of the 3 Open in Praat scripts reads it today, so that part is untested.
- [x] Editor shortcuts panel (user, 2026-12-15): docked above the status bar; one line of the
  shortcuts for what has focus, in short words; "All shortcuts" expands it to the full list
  grouped by menu ("Less" collapses; heading "Keyboard shortcuts"). View ▸ Shortcuts panel and
  Ctrl+/ toggle it; Help ▸ Keyboard shortcuts opens it expanded; the popup goes. On at first;
  on/off and expanded are remembered. Lines: Waveform: Space play · ←→ move · ↑↓ zoom ·
  Shift+←→ select · M marker · [ ] jump · H head/tail · T transients · Z snap · L loop ·
  Ctrl+X/C/V cut/copy/paste · Ctrl+Z undo · Ctrl+K processes. BROWSE: ↑↓ move · Enter open ·
  Backspace up · A audition · F2 rename · Del trash · type to filter. OPEN: ↑↓ switch · F2
  rename · Del trash · Ctrl+S save · Ctrl+W close. Curve editor: drag move · double-click add ·
  right-click remove · Del delete point · Ctrl+Z undo · Esc done. Process panel: Space preview ·
  Esc close · Ctrl+K processes. Keys follow Settings ▸ Keys.
  The full list keeps the line's colours: keys yellow, words grey (user, 2026-12-16).

### Automated checklist tests (user, 2026-12-15)
- [x] e2e/: WebDriver (WebKitWebDriver) drives the release binary on an invisible display, on
  the silent sink with no fallback (`audioguard` stops any test stream that reaches a real
  sink). `SHINUI_TEST_DIALOGS=1` makes every dialog take scripted answers (src/dialog.ts).
  `python3 e2e/run.py [s15 …] [-k name]`; results in docs/AUTO-TEST-RESULTS.md; the checklist
  page tags passed and failed lines "auto-tested ✓ / ✗". The page is built by
  `python3 e2e/page/gen_checklist.py` (into e2e/out/page/index.html, moved into the repo
  2026-12-16 after a reboot wiped its /tmp copy).
- [x] Fixes from the first run (user picked all, 2026-12-15):
  - Rhythmic Imprinting with Generate only keeps its rows when Apply opens the result: a
    process whose current rows read no audio keeps them when the active file changes.
  - Gestural Interplay: Export_files on with Edit_mix_output_and_cache off shows "Choose an
    export folder, or turn Export_files off." and greys Apply (the script then gets an empty
    folder). A row on a closed page counts with its default.
  - PlayMultichannel: the Device row keeps the last device across panel reopen and restarts
    (local storage, like the Recorder's input).
  - Spectral Inharmonicity Export_files in the non-bell modes: source edit defines dblTab
    before the "Exported:" line (the script's line named it in every mode).
  - Not app bugs, tests fixed: Pitch Loop Finder's "Repeat 1" was outside the view (the panel
    narrows the waveform and keeps the zoom, kept as is); Bell synthesis Standards was clicked
    while the button moved.
- [x] Partial tests extended to full checks (2026-12-15): dashed finding flags, Rhythmic
  Imprinting after Apply, custom ring / ring wrap / ambisonic ±180, amplitude zoom by pixels,
  Record greyed on streamed files and formant views, the 11 Show… page toggles, Basic Mirror's
  defaults, Export_files into an empty folder (a fake home), Create envelope leaves the render
  unchanged.
- [x] Random seed 0 (user, 2026-12-15): a seed row whose 0 means "new each run"
  (`ParamDef::random_when_zero`; the converter marks 129 Praat rows from labels and from the
  scripts' `seed > 0 / <> 0 / = 0` tests, plus 4 CDP rows by their descriptions) no longer
  comes back from the cache. Panel: one variation per preview, Apply reuses it, a new one after
  each Apply. Node window: one per patch (`Patch.variation`, never saved), new on each Render.
- [x] Node window (user, 2026-12-15): envelope rows' curve and outline at 50%, the curve behind
  the text; render errors and refusals in a red box at the top of the right sidebar (× or the
  next render clears it), not in the toolbar.
- [x] praat-audiotools bump 5ad9315 → fddec51 (user, 2026-12-15): Universal Convolution
  Generator renamed and reworked (v0.4.4 wizard: Step 1 answered "Edit >", each variant's
  Preset lists only its presets and fills the rows, row defaults from `setDefaults`, the
  algorithm sent by number); Artificial Room's new rows (Stereo_width_percent only for Stereo
  Room / Independent Spaces); LatentPbind's new Advanced rows; new Generative Temporal
  Polyphony (3 pages, new file) and Cellular Ensemble (4 pages, presets fill them, Synthesis
  presets need no file, Audio/Adaptive presets and Audio Corpus / Adaptive Ensemble modes read
  the selection, a "Stems folder" row replaces the folder dialog). The Vector Chain presets
  regenerated in docs/vector-chain-presets (not copied to the tui-wave chain folder).
- [x] Found by the new tests and fixed (2026-12-15): an untouched auto-seeded Random_seed at 0
  (Universal Convolution Generator) now varies too; ticking a page toggle no longer switches
  the preset to Custom (Custom kept the page open, so the toggle could not close it: GTP,
  Cellular Ensemble and the older Custom-opens-the-page processes).
- [x] Node window picks up files opened, closed or renamed after it opened (user, 2026-12-16):
  the editor sends "editor-buffers" whenever its file list changes. Close (Ctrl+W) and
  Ctrl+Shift+N reopen it (the earlier failure was WebDriver's, not the app's).
- [x] Process panel takes keyboard focus on any click inside it (tabindex -1), so Space
  previews as the shortcuts line says instead of playing the file (user, 2026-12-16).

### Later
- Large-file streaming (core support exists), markers/cue points, export (FLAC/MP3),
  head/tail marks, multichannel tools. Keep a feature-parity checklist against tui-wave's
  README.
- Packaging (AppImage, .exe, .dmg), including bundling the external engines (see §3).
- [x] CDP fixes from Spaghetti CDP (user, 2026-12-28): third_party/cdp8 holds the CDP8 commit
  (COMMIT, 28bc42c) and GnOhm-Labs' patch (LGPL-2.1); scripts/build-cdp.sh and install.sh both
  read them, so install.sh now builds that commit, not CDP's newest. The release's source
  tarball has the fixes in. Tested on Linux: 319 of 422 catalog processes, each number setting
  at default, min and max: 279 give identical output, none got worse. Corrected: Glisten pitch
  shift, curves on Cascade, negative Psow Space separation, Hilite Arpeggiate levels, Waveset
  Thin (Drop Weakest). Still open: specfnu 19 (Randomise Partials, Keep Formants) crashes on
  exit after it writes its sound, and pitch transp 1/3 crash at the maximum setting. The
  patched build is not yet tested on a Mac.
- [x] 136 CDP processes that Spaghetti CDP has and shinui lacked (user, 2026-12-28), at the end
  of catalog_extra.toml, written from CDP's own usage texts. `CdpLayout` (def.rs) holds what
  differs from CDP's usual command: steps before it, argument order, the file it writes,
  settings left out at 0, mixing to stereo (equal power, down to 0.98 only above 1). Checked by
  `processes_from_spaghetti_run_on_fitting_sounds` (SHINUI_CDP_SMOKE=1, SHINUI_CDP_DIR=~/cdp;
  the repository's own ./cdp folder is an old CDP). SHINUI_NEW_CDP_SECS,
  SHINUI_NEW_CDP_STEREO and SHINUI_NEW_CDP_RATE run it on longer, stereo and other-rate sounds.
  A stereo sound is mixed to mono for those that spread one sound over speakers. Known
  CDP faults: splinter finds its moment only in about the first 5 seconds, grain r_extend can
  hang on some sounds. Eight need the fixed CDP and say so on an
  older one. distwarp is built into our CDP (third_party/cdp8/distwarp.patch). Not added,
  because shinui has the same command: Glide Between Moments (morph glide), Reverse Tails
  (distmore segsbkwd 1).
- [x] Help in the main window (user, 2026-12-28): src/HelpPanel.tsx, a floating panel left of the
  process panel, opened by a ? button beside the title or F1, also in the curve editor. Lists only
  settings that have an explanation (none in Praat, 136 of 1750 in Airwindows).
- [x] Renamed processes (user, 2026-12-28; a saved patch said "This process isn't in the catalog"): the
  fddec51 → f09e8a8 bump gave 9 processes another key ("… (2)" lost its duplicate). model/cdp/renamed.json
  maps old keys to new; patches, the remembered patch, chains, presets, favourites and recent processes
  are read through it. scripts/renamed_processes.py keeps it, run by update-upstream.sh. Not repairable:
  a patch with the deleted first script, whose key the other one has now.
- [x] File ▸ Open Recent (user, 2026-12-28), main window: a submenu with the last 10 files opened or
  saved with Save As (model/recent_files.rs, ~/.config/shinui/recent_files.toml); missing files are
  hidden, Clear Recent is last, greyed out when empty.
- [x] Engine names in the node window's colours, everywhere they appear (user, 2026-12-28; src/EngineMark.tsx).
- [x] Process list by category (user, 2026-12-28), both windows: 17 folding headings
  (crates/shinui-core/src/model/cdp/heading.rs), "By category" / "By engine" (category first,
  remembered), stars kept in ~/.config/shinui/favourites.toml, the engine at the right of a row.

---

## 3. Licensing: shipping CDP, Praat and praatAudioTools with shinui

Summary of research on 2026-12-07. **This is not legal advice.** Have a lawyer or the FSF
licensing FAQ confirm it before a public release.

| Component | Licence | Can shinui (MIT) ship it? | What it requires |
|---|---|---|---|
| **CDP** (CDP8) | LGPL-2.1-or-later (repo `LICENSE` is the 2.1 text; 384 source files say "or any later version"; "Copyright (c) 1983-2013 Trevor Wishart and Composers Desktop Project Ltd") | Yes. shinui runs the binaries as separate programs, so shinui's own code stays MIT. | Ship the LGPL text and the copyright notices. Give access to the **exact source** of the shipped binaries. For a download, LGPL-2.1 §4 means offering that source "from the same place" (e.g. the same release page). Just linking upstream is weaker. A 3-year written offer is the §6(c) route. Any changes you make to CDP stay LGPL. |
| **Praat** | GPL-3.0-or-later (README §2.1; it bundles libraries by others) | Yes, as a **separate program in the same package**. GPL-3 §5 explicitly allows this kind of "aggregate". shinui talks to it at arm's length (generated scripts, WAV files, command line), so shinui stays MIT. | Ship the GPL-3 text. Provide the **Corresponding Source** of the exact Praat build. For downloads, GPL-3 §6(d) applies: the source is available from the same or an equivalent place, kept up as long as the binary is. The 3-year written offer, §6(b), is for physical media. Don't modify it, or publish any modifications under the GPL. |
| **praatAudioTools** | MIT (README "License: MIT"; about 540 scripts carry a `License: MIT` header, 19 have none; **no top-level LICENSE file**) | **Decided: not vendored.** Users pull the author's repo themselves, whole (2026-12-07). | Nothing for shinui to redistribute. shinui only reads and runs the user's checkout. |

**What to watch for**
1. **CDP provenance.** The binaries in `shinui/cdp/` were built from a **clean clone of upstream CDP8 `main` at `28bc42c`**
   (`/home/dingus/scripts/CDP8`, cloned 2026-07-06; the commit is on `origin/main`, with no
   local changes). So the exact source is public. Ship a source archive of that commit next to
   any release, or better, build in CI from a pinned commit. praatAudioTools'
   own bundled Windows CDP `.exe` files have **unknown source provenance** (their notice says
   so). Don't ship those.
2. **(Moot: praatAudioTools is not vendored.)** For the record: besides the MIT scripts, it carries 19 CDP Windows
   binaries, Max/MSP packages (zip files), a **VST3 plugin binary**, CI payloads, and 32 WAV files
   (`Spatial & Surround/Kemar_HRIR`, KEMAR head-related impulse responses, whose licence and
   attribution aren't stated in the repo), with no licences stated. Vendor only what shinui runs: `.praat`, `.py`, `.tsv` and the
   data files they read. That is the same set the catalog converter already uses.
3. **19 scripts have no licence header.** The README's repository-wide MIT statement covers
   them. Asking the author to add a `LICENSE` file would remove any doubt.
4. **Praat on macOS.** Putting `Praat.app` inside `shinui.app` means re-signing and
   notarizing it. On Linux, Praat needs GTK3, which shinui already depends on. It adds roughly
   40 MB.
5. **The Python venv** (numpy/scipy/soundfile for the `py` scripts): the packages are BSD, but
   their wheels bundle other libraries (OpenBLAS, libsndfile under LGPL, gfortran runtime).
   Installing it at first run avoids that; shipping it means adding those notices too.
6. **Notices.** `THIRD_PARTY_NOTICES.md` currently says that nothing is bundled. It must be
   rewritten when that changes, including a "how to get the source" section for CDP and Praat.

**Options**
- **A. Keep everything external** (as now). This is the simplest legally, but users have to
  install Praat and CDP and fetch the scripts.
- **B. Bundle CDP, Praat stays external.** CDP builds from a pinned commit in CI. This
  needs little more than LGPL compliance.
- **C. Bundle CDP and Praat.** Fully self-contained. Adds GPL source-offer duties, and on macOS
  the work of re-signing Praat.

---

## 4. Open decisions (ask before the related work starts)
- §3: bundle CDP and/or Praat, or keep them external, and when (packaging is "not now").
  praatAudioTools is settled: users pull it themselves.
- M0 housekeeping questions.
- M1 step 9: user-facing text in the jobs list, the stale-result prompt, and the Files sidebar
  (mockups show placeholders).
- M3: patch file extension and name; node visual design (judged hands-on).
- M2: some praatAudioTools scripts call `Play` themselves during a run (heard in the smoke
  test). Should shinui silence script playback during renders and previews, so only shinui's
  own transport makes sound?
