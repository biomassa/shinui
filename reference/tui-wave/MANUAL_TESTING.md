# Manual testing checklist

Re-run before any tag/release. These exercise TUI/audio behavior that automated tests
can't practically cover (real terminal emulators, real audio hardware, human judgment of
"does this feel right").

- [ ] Terminal restores correctly after a normal quit (`q`) and after a forced panic.
- [ ] Resize the terminal (smaller and larger) while the app is running — waveform, menu,
      and toolbar all reflow without corruption or stale click targets.
- [ ] Play audio, then resize the terminal mid-playback — no audio glitch or dropout.
- [ ] Play audio, then hold a zoom/scroll key — no audio stutter.
- [ ] Click each toolbar button and confirm it matches its keyboard shortcut's effect.
- [ ] Open each top-level menu via Alt+letter, navigate with arrows, activate with Enter;
      repeat via mouse click; confirm identical results. Also try the F10 fallback.
- [ ] Test in at least two terminal emulators (e.g. a plain terminal + tmux) — Alt-key and
      mouse reporting vary across terminals/multiplexers.
- [ ] Load a real-world WAV (not just the test fixtures) at a few sample rates (44.1k,
      48k, 96k) and bit depths (16-bit, 24-bit, 32-bit float).
- [ ] Save, then reload the saved file — confirm round-trip fidelity.
- [ ] Test on both Linux and macOS before calling a phase done — cpal/rodio backend
      behavior (ALSA/PulseAudio vs CoreAudio) is the most likely source of platform bugs.
- [ ] Open a very long file (30+ minutes) — confirm scroll/zoom stays responsive and
      memory usage is sane.

## Zero line and time ruler

- [ ] The amplitude-zero line is visible through silence and through quiet passages in both
      mono and stereo files, in *both* text mode and graphics mode (`g`) — pale enough to
      read as a background reference, with the waveform drawn over it, not under it.
- [ ] View → Time Ruler toggles the m:ss row above the status bar; the checkmark tracks it
      and the setting survives a restart.
- [ ] Zoom from fully-out to single-sample zoom — the ruler's tick interval steps through
      round values (minutes → seconds → milliseconds), labels never overprint the next tick,
      and a tick lines up with the waveform column holding that instant.
- [ ] Scroll horizontally — ticks stay on round absolute times rather than renumbering from
      the left edge.

## Buffer panel

- [ ] Edit a saved buffer (leave it dirty), focus the Buffers panel, press `Ctrl+L` (or
      click the toolbar's Reload button) — a confirm prompt appears; Esc cancels and keeps
      the edit, `y` reloads from disk and discards it.
- [ ] Reload a clean (non-dirty) buffer — no confirm, it just reloads immediately.
- [ ] After a reload, `Ctrl+Z` should have nothing to undo (history was cleared, not just
      the edit).
- [ ] Reload a never-saved (no path) buffer — silent no-op, doesn't crash or prompt.
- [ ] Reload while cue markers are set — the reloaded markers come from the file on disk
      (edit/move a marker without saving, reload, confirm it snaps back to the saved marker).

## CDP processing

Requires a real CDP install; point at it via **Options → Configure CDP Directory…** (or the
first-run prompt). Automated coverage exists (`cargo test cdp::`, plus gated real-CDP tests
against `./cdp`), but these exercise the audio-device and terminal paths tests can't.

- [ ] First-run: with no `cdp_dir` configured, `Ctrl+P` opens the setup prompt; a bad path
      shows an inline error and stays open; a good path proceeds to the browser and persists.
- [ ] The setup prompt is a fixed width — it does **not** grow as you type a long path.
- [ ] Browse: typing filters the list live; `↑`/`↓` select; the footer shows the description.
- [ ] The blank row directly above the hints bar reads as a totally clean, undivided line —
      the Processes/Description column dividers stop at the end of the list and don't poke
      into it as stray vertical bar fragments.
- [ ] Apply a simple time-domain process (e.g. Blur → Average, or Modify → Speed) to a
      selection, then to the whole file (no selection) — result splices in, `Ctrl+Z` restores.
- [ ] After a process applies, the selection is cleared and `Space` immediately plays the
      result (no need to click/deselect first).
- [ ] The progress dialog closes **on its own** when the job finishes — no stray keypress
      needed — and its spinner/step counter animates while running.
- [ ] Cancel a long-running process with `Esc` — the dialog stays up until the job actually
      stops, then closes.
- [ ] Force an error (an out-of-range value that bypasses validation, or a mono-only process
      on a stereo file) — CDP's error text appears in the scrollable output viewer.
- [ ] A spectral process (e.g. Blur → Blur) on a stereo file — confirms the automatic
      pvoc-analysis/resynthesis wrap and dual-mono handling both work.
- [ ] A dual-input process (e.g. Combine → Sum, or Morph): open a second file in another
      buffer, pick it in the **Second input** row, and confirm the result combines both.
- [ ] In a process dialog press `Ctrl+B`: the hint changes to `write to new buffer`. Apply
      opens a new buffer with the result and the source buffer does not change. Click the hint
      to change it back. Open a SYNTH process: the hint is grey and `Ctrl+B` does nothing.
- [ ] Preview a process, hear it without the document changing; then Apply without changing a
      parameter and confirm it's instant (reuses the preview, no second CDP run).
- [ ] After any run, `/tmp/tui-wave-cdp-*` temp directories are gone (cleaned up, even on
      cancel/error).
- [ ] Kill the app mid-run (`kill -9` while a long CDP process is going) to leave a
      `/tmp/tui-wave-cdp-<pid>-*` behind. Relaunch and run any CDP process: the leftover is only
      swept if the new instance happens to reuse that PID, so instead confirm the sweep directly —
      create `/tmp/tui-wave-cdp-$$-9-9/` by hand from a shell, note that `$$` is the *shell's* PID,
      and check it is untouched by an unrelated tui-wave launch. Nothing belonging to a live
      instance may ever be removed.

### Saving is non-destructive (write-then-rename)

- [ ] Save over an existing file: while it writes, no `.take.wav.tui-wave-tmp-*` file should be
      visible in the folder afterwards, and the file must open again cleanly.
- [ ] Fill a small volume (or point Save As at a full disk / read-only mount) and save over an
      existing file there. The save must fail with a dialog and **the original must still open and
      play** — before staging, it was truncated to a half-written file.
- [ ] Streamed Save As onto a path that already holds a file, then cancel with Esc partway. The
      pre-existing file must still be there — cancelling used to delete it.
- [ ] On Linux/macOS: `chmod 640` a file, save over it, and confirm the mode is still 640.
- [ ] Apply a process with a tweaked (non-default) parameter, close the browser, reopen it
      (`Ctrl+P`), press `Ctrl+L` ("recall last") — the params dialog reopens on the same
      process with your tweaked value still there, not the default. Preview-only (never
      Apply) must **not** update it. Press `Ctrl+L` before ever applying anything (fresh
      config) — an inline message appears instead of a silent no-op. Plain `l` (no Ctrl)
      must still type into the search box as normal.
- [ ] Type a value by hand into a process's field (don't save it as a preset yet), then
      Left/Right cycle through 2+ saved presets on the Preset row — cycling all the way past
      the last preset (or back past the first) should wrap around to "(none)" with your
      hand-typed value restored, not lost.
- [ ] Open any automatable field's breakpoint envelope editor (`e`) — the "Preset" row at the
      top works like the CDP Process/Chain preset rows: draw a shape, press `s`, name it,
      Enter (saves and selects it immediately, no separate dialog to navigate). Open a
      **different** process's (or a different param's) envelope editor, `Tab`/`Shift+Tab`
      cycle through every saved preset (system-wide, not tied to one process/param), loading
      each one immediately (rescaled to fit that field's own time/value range) — no separate
      picker to open first. `d` deletes the currently-cycled-to preset immediately. Draw a
      custom shape *before* ever pressing Tab, then Tab through every saved preset — one more
      Tab past the last should wrap back around to "(none)" with your original hand-drawn
      shape restored intact, not lost.

### CDP Chain (Ctrl+H)

Automated coverage exists (chain model/validation/persistence unit tests including 3-level
side-chain nesting, plus gated real-CDP end-to-end tests for a real 2-step chain run *and*
a real per-step Preview mid-edit — see `cargo test chain`), but the dialog-stacking
interaction itself (Chain editor → Browser → Params → back to Chain editor, and the nested
suspend/resume stack for "Configure Side-Chain...") is exactly the class of thing that
resists automated testing per this file's own convention.

- [ ] `Ctrl+H` / CDP menu → "CDP Chain..." opens the chain editor on an empty draft.
- [ ] "+ Add step" → Enter opens the (filtered — no synthesis/curve/glob-output processes)
      browser; picking one opens its params; Apply commits it to the chain list.
- [ ] **Preview** on a step's params (while adding/editing it as part of a chain) actually
      plays audio: runs the real, already-committed steps before it in the chain, plus this
      step's current in-progress values, then returns you to the same params screen with
      your fields untouched — confirm it does **not** add anything to the chain list.
- [ ] Build a 3-step chain of ordinary single-input processes (e.g. Blur Average → Focus
      Freeze → Gain), reorder one with Shift+↑/↓, delete one with `d`.
- [ ] Add a dual-input step (e.g. Combine Mean): Left/Right on its row picks a second open
      buffer directly. Reopen that step's own params (Enter) — the **Second input** row
      should already show the same buffer you picked, not silently reset to the default;
      changing it there and committing should update what the chain-editor row shows too
      (both pickers read/write the same state).
- [ ] From inside a dual-input step's own params, focus the Second input row and press `x`
      ("Configure Side-Chain...") — this suspends that params screen and opens the browser to
      add a step to its side-chain; committing that nested step returns you to the
      **suspended parent step's own params**, not the top-level chain editor. Repeat one more
      level deep (make that side-chain step itself dual-input and give *it* a side-chain) to
      confirm nesting isn't capped at one level.
- [ ] Save the chain (`s`, type a name, Enter); Esc out and reopen the chain editor — the
      preset row shows it; Left/Right loads it back with the same steps (the second-input
      buffer picks do **not** persist — you're prompted to re-pick, by design).
- [ ] Build a chain by hand (don't save it yet), then Left/Right cycle through 2+ saved chain
      presets — cycling all the way past the last preset (or back past the first) should wrap
      around to "(none)" with your hand-built steps restored, not lost.
- [ ] "Preview the whole chain" row (hears the result without touching the document), then
      Run it — confirms it splices as **one** undo step (`Ctrl+Z` reverts the whole chain in
      one press, not once per step).
- [ ] Build a 3+ step chain, select a middle step, press `p` ("preview here") — hears only
      that step's output (steps after it are not run), document untouched, back on the chain
      editor. Select the Preset/Add step/Preview/Run rows in turn — `p` in the hints bar
      should visibly grey out (vs. the normal orange shortcut color) on all of them, and
      pressing it should do nothing.
- [ ] Trigger a validation error (an empty chain's Run, or a dual-input step with no buffer
      picked) — an inline message appears on the chain editor rather than a crash/silent
      no-op.
- [ ] Drop a marker inside a selection, build a chain of a couple of ordinary time-domain
      processes (e.g. Gain, Reverse) on that selection, and Run it — the marker should
      still be there at (roughly) the same position afterward (automated coverage:
      `markers_survive_a_real_multi_step_chain_splice`), same as it would after any single
      CDP process.
- [ ] In the Browser and the chain editor's own step list, every spectral process (Spectral
      Average/Blur, Focus Freeze, etc.) shows a pale `[pvoc]` badge; an ordinary time-domain
      process (Gain, Reverse, Invert Polarity) does not. Build a chain of 2+ *adjacent*
      spectral steps and Run it — confirm it still works exactly like before (one undo step,
      correct audio) even though it's now internally a single merged anal/synth job instead
      of one pair per step (nothing to see directly in the UI here beyond it working — the
      automated coverage in `cargo test spectral_chain_merges` is what actually confirms the
      merge itself happened).
- [ ] Build a chain mixing time-domain and spectral steps (e.g. Gain → Blur → Blur →
      Reverse) — pale "PVOC Analyze"/"PVOC Resynthesize" rows should appear bracketing just
      the two adjacent Blur steps (one shared pair, not one per step), never on/around the
      Gain or Reverse rows. Reorder steps with Shift+↑/↓, add/delete a step — the bracket
      should immediately recalculate to the new positions. Confirm the cursor (Up/Down)
      skips straight over these rows entirely — they're never selectable, Enter/`d`/Left-
      Right do nothing to them because the cursor can never actually land on one. Add a
      dual-input spectral step (Combine Mean) next to an ordinary spectral one — it should
      get its *own* separate Analyze/Resynthesize bracket, never merged with its neighbor.
- [ ] Build a chain, Run it (not just Preview), then close the chain editor and build/leave a
      *different*, unsaved draft in progress. Reopen the chain editor and press `l` ("Recall
      last chain") — the draft is replaced by the one you actually ran, not the abandoned one.
      Confirm it does **not** appear in the `(N saved)` preset count and does not show up when
      cycling named presets with Left/Right on the Preset row.
- [ ] Press `l` before ever running any chain (fresh config) — an inline error appears instead
      of a silent no-op or a crash.
- [ ] Preview-only (never Run) a chain, then press `l` — confirms Preview does **not** update
      the recalled-last-chain slot, only a real Run/splice does.

## Head/Tail marks and the DISTMORE family

- [ ] Press `h` a few times at different cursor positions — orange dashed lines appear,
      labelled `H1`, `T1`, `H2`, `T2`… on the row *below* the ordinary marker labels, and the
      status bar shows `H/T: N pairs`. Add an odd fifth mark: the status bar should read
      `H/T: 2 pairs +1`.
- [ ] Insert one *between* two existing marks — every later label should renumber (an old `H2`
      becomes `T2`, and so on). This is the whole point of roles being derived from position.
- [ ] Press `H` — the mark nearest the cursor is deleted, not the last one placed. `Ctrl+Z`
      brings it back at the same position.
- [ ] Drop an ordinary marker (`m`) and a head/tail mark (`h`) at the same position — both
      lines and both labels must stay readable; `M` must delete only the marker and `H` only
      the head/tail mark.
- [ ] Drag a head/tail mark's label with the mouse — the line follows, and one whole drag is a
      single `Ctrl+Z`. Drag one *past* its neighbour: labels must renumber to stay in order.
      Drag one exactly onto another: they must merge rather than stack.
- [ ] Save the file. A `<name>.headstails` file should appear next to the `.wav`; open it in a
      text editor — plain seconds, one per line, in order. Close the buffer, reopen the file:
      the marks come back at the same positions.
- [ ] Delete every mark and save again — the `.headstails` file should be **gone**, and
      reopening the file shows no marks. Save a file that never had any: no sidecar is created.
- [ ] Save As to a different filename — the sidecar is written next to the *new* file, and the
      original's sidecar is left as it was.
- [ ] Cut/paste/trim audio before some marks, then check the marks still sit on the same
      audible points. Undo — they should return exactly, including any that fell inside a cut.
- [ ] Resample the file: marks scale with the rate. Undo restores them exactly.
- [ ] Open a DISTMORE process (CDP Process → search "distmore") with **no** head/tail marks
      placed — Apply/Preview should show an inline error naming the `h` key, not a CDP failure
      dump. Place two marks (one pair) and retry: still blocked. Place four: it runs.
- [ ] With 3+ pairs placed across the file, select a *sub-range* containing only 2 of them and
      run a DISTMORE process — it should succeed and affect only the selection. Select a range
      containing fewer than 2 complete pairs: blocked with the same inline error.
- [ ] Run `distmore bright` mode 2 and `distmore segsbkwd` mode 3 on a real recording with
      marks on syllable/note onsets — the result should be audibly resegmented, not silence
      and not the input unchanged.


## Mouse operation of dialogs

- [ ] In every dialog, clicking a row focuses it; clicking a checkbox toggles it; clicking a
      value field puts the caret at the clicked character rather than only focusing the field.
- [ ] In the CDP params dialog, clicking the "input buffers" row opens the picker (Enter is no
      longer the only way in), and the bottom hint bar reads `Enter:pick` while that row is
      focused and `Enter:run` everywhere else.
- [ ] The "input buffers" row never spills past the dialog's right border, before or after a
      selection is made — check with `repair repair` (two groups, the longest summary) and
      several buffers picked.
- [ ] Save a preset on a variadic process (e.g. Pulser Multi) with two buffers picked, change
      the pick, then load the preset back — the original buffers return in the same order.
      Close one of those buffers, reopen the dialog and load the preset — the picker resets to
      "1 file: selection only" rather than half-restoring.
- [ ] Run a variadic process, then Ctrl+L ("Recall last process") in the browser — the picked
      buffers come back too, not just the numeric params.
- [ ] Wheel-scroll inside any dialog with a scrolling list (browser, output viewer, pickers).

## Parameter sliders

- [ ] Open an Airwindows process (every parameter is `[0-1]`). Each row shows a dotted track with
      a round knob left of its number. Left/Right step the knob one cell and the number updates;
      Up/Down move between rows without changing any value. Holding Right stops at the right-hand
      end rather than wrapping around to the left.
- [ ] With a slider focused, type a number — the field is replaced from scratch (not appended to)
      and the knob jumps to the nearest cell. Type a value deliberately off-stop (e.g. `0.4271`)
      and press Apply: the value that runs is the one you typed, not a rounded one.
- [ ] Click a cell of a track: the knob goes there and the row takes focus. Press and drag along
      the track — the value follows the pointer, including when you drag past either end (it pins
      to that end) and when you wander onto another row. Release, then move the mouse over the
      dialog again — nothing moves.
- [ ] Click on the *number* beside a track, and on the range label left of it — neither should
      move the slider.
- [ ] Open a Praat process with a one-sided range (`[>0]` or `[≥…]`) — those rows have no track at
      all, and their values still line up with the sliders' numbers above and below them.
- [ ] Open `blur avrg` (Channels, `[1-200]`, declared exponential). Stepping from the left end
      should climb slowly at first (1, 1.5, 2.1, …) rather than in even jumps of ~14.
- [ ] Find an integer parameter with a small range (a mode selector, e.g. `[0-3]`) — it should
      have as many stops as it has legal values, and *every* Left/Right press should change the
      number, never just move the knob.
- [ ] Shrink the terminal until the dialog no longer fits. The sliders should disappear entirely
      and the rows render as plain label/range/number — the number field must never be the thing
      that gets clipped off the right edge. Widen it again and they come back.
- [ ] In the list editor (`grain reposition`, `e` on the field), table editor (`tapdelay`) and
      marker-time editor (`focus freeze`): Left/Right adjust the selected cell, Up/Down change
      row, **Tab/Shift+Tab** change column. Clicking and dragging a track works there too.
- [ ] In the hilite-band editor there is one track on its own line under the list, labelled with
      the selected cell's name. Tab between cells — the track follows, and shows nothing on a
      checkbox cell without the list jumping up or down a row.
- [ ] In a table with a time column, drag a row's time slider past the row above/below it — it
      should stop just short rather than crossing over.
- [ ] The envelope/curve editor is deliberately unchanged: its arrows still move breakpoints.

## Stepping back with Esc

- [ ] Alt+X, type a search, arrow down a few rows, Enter into a process. Esc — you should land
      back on the browser with the *same* search text and the *same* row highlighted, not a fresh
      one. Esc again closes to the waveform.
- [ ] Change some values in a process, Esc back, then Enter into the same process again — the
      values should be back to their defaults. Esc means cancel.
- [ ] Ctrl+H (chain editor), add a step, pick a process, Enter into its params. Esc, Esc, Esc
      should walk params → browser → chain editor → waveform, one level per press, with the chain
      you were building still intact when you pass through the editor.
- [ ] After abandoning a chain step that way, open a plain Alt+X browser — it must show the full
      process list, not the filtered chain-mode one.
- [ ] Open a process, Preview it, then Esc — you should still land on the browser (the preview
      path rebuilds the dialog, so this is the case most likely to lose the way back).
- [ ] Esc out of an existing chain step's params (select a step in the editor and Enter on it) —
      that returns straight to the chain editor, since it was never opened from the browser.

## DISTMORE selection handling (2026-07-27)

- [ ] With **nothing** selected, run a DISTMORE process — it should act on the whole file and
      use every mark in it.
- [ ] Make a deliberate selection spanning 2+ complete pairs and run one — only that range is
      processed, and only the marks inside it are used.
- [ ] Make a tiny selection (a one-column drag) containing no complete pair and run one — it
      should quietly widen to the whole file and succeed, *not* fail with the "found 0 pairs"
      error. That error should now only appear when the whole file genuinely has too few marks.
- [ ] Run a non-DISTMORE process (e.g. Spectral Blur) with the same tiny selection — it must
      still process only that fragment; the widening is DISTMORE-only.
- [ ] Place marks, run a DISTMORE process, then Ctrl+Z — the marks must come back exactly.
      Repeat with a length-preserving mode (segsbkwd): the marks should not move at all.

## Tesselate's Sources table (2026-07-27)

- [ ] Open Tesselate with several buffers available. Pick 3 extra buffers — the Sources table
      should grow to 4 rows on its own, with **different** Entry Delays (CDP collapses two
      sources that share one).
- [ ] Un-pick a buffer — the table shrinks by a row. Type a value into row 1, then pick
      another buffer: your typed row must survive untouched and the new row's delay must be
      staggered past it, not reset.
- [ ] Run it with 3+ sources — it should succeed, not fail with "No of data items … doesn't
      correspond to no of input files".
- [ ] Load a saved Tesselate preset, and Ctrl+L "Recall last process" — the table's row count
      must match the restored pick in both cases.

## Multichannel and other formats (2026-07-29)

Needs a real multichannel file (10+ channels; 30 is the case this was built for) and a FLAC,
an AIFF and an MP3 in one directory.

### Channel viewport

- [ ] Open a 30-channel file. Exactly **six** panes should be drawn, each tall enough to show
      its dB gutter marks and a zero line distinct from the trace. The title reads
      `ch 1-6 of 30`, and a scrollbar sits on the right edge.
- [ ] Scroll the mouse wheel over the waveform through all 30 channels and back. The title and
      the scrollbar thumb must track, and the last window must be flush (`ch 25-30 of 30`), not
      channel 30 plus five blanks.
- [ ] `,`/`.` move one channel, `<`/`>` a whole window. All four clamp at the ends.
- [ ] Toggle graphics mode (`g`) and scroll again. **This is where a bug would show as a
      channel's waveform appearing in the wrong pane** — check a few channels against text mode.
- [ ] Markers, head/tail marks, the time ruler and click-to-seek all still behave while
      scrolled; marker labels stay on the topmost visible pane.
- [ ] Resize the terminal while scrolled to the end.
- [ ] Re-open a stereo file: **nothing** should have changed — no title indicator, no
      scrollbar, wheel inert over the waveform.

### Multichannel playback (stereo fold-down)

- [ ] Play a 30-channel file. Audio comes out of **both** speakers and nothing is silent, muffled
      or wildly distorted. Before this existed a many-channel file was handed to the device as-is
      and whatever came out was the mixer's guess.
- [ ] Confirm the routing on a file where you know which channel is which: a signal on **channel 1
      alone** must come out **left only**, one on **channel 2 alone** must come out **right only**.
      Channels 3 and 5 join the left, 4 and 6 the right.
- [ ] Play a file with many loud channels at once. The limiter should be audible as gentle
      saturation on peaks rather than as harsh clipping, and never louder than -1 dBFS.
- [ ] **Level check across densities.** Play a mostly-empty 56-channel take (the generated fixture
      is deliberately mostly silent), then a dense one. Both must monitor at a comparable, usable
      level. If the sparse one is dramatically quieter, the gain divisor is counting channel slots
      instead of channels carrying signal.
- [ ] Run Remove Empty Channels, then play again. The level should barely move — dropping dead
      channels changes no gain, because they were never counted. Then Ctrl+Z and play again.
- [ ] Play a **mono** and a **stereo** file. These are not folded and not limited — a full-scale
      stereo file must sound exactly as it did before, with no softening of peaks.
- [ ] Run Remove Empty Channels on a 30-channel file down to two channels, then play: it should now
      play as an ordinary stereo file (pass-through, no fold, no limiter).
- [ ] Audition preview (hovering a multichannel file in the Files panel) and a CDP preview of a
      multichannel result both fold down the same way.

### Remove Empty Channels

- [ ] Process ▸ Remove Empty Channels on the 30-channel file at the default -48.0. Only the
      channels with real audio survive; the count in the title and the pane layout update.
- [ ] Play it — audio still comes out and the playhead tracks.
- [ ] Ctrl+Z brings all 30 back, in order, with their audio. Ctrl+Y removes them again.
- [ ] Threshold `0` and `-200` both refuse with a message and push nothing onto the undo stack
      (a following Ctrl+Z must undo whatever came *before*, not appear to do nothing).
- [ ] Save the trimmed buffer, reopen it — the channel count stuck.

### Export Channels

- [ ] File ▸ Export Channels on the 30-channel file. The header reports the real channel count,
      rate and depth. On a tall terminal all 30 rows show; on a short one `▲ N more` / `▼ N more`
      appear and the highlighted row stays visible.
- [ ] Space pairs/unpairs with the row below (bracket glyphs follow), ←→ cycle Mono/Skip/Stereo
      pair, and the Output file column and the summary line update live.
- [ ] Export, then open the `channels/` subfolder in the Files panel. Names are zero-padded
      (`_ch01-02`, `_ch29-30`) and sort in channel order. **Audition `_ch05-06` and confirm it
      really is channels 5 and 6.**
- [ ] A source with markers produces outputs whose markers land at the same times.
- [ ] On a mono file the action refuses instead of opening a one-row dialog.

### Opening FLAC and AIFF

- [ ] Launch with no argument in the mixed directory. The WAV, FLAC and AIFF appear intermixed
      and sorted; the **MP3 does not** (it is export-only).
- [ ] Open each: header channel count, rate and depth are right, the waveform looks right, and
      playback sounds right.
- [ ] Hover each in the Files panel — audition preview plays.
- [ ] Open the FLAC, edit it, press **Ctrl+S**. Save As must open prefilled `<stem>.wav` at the
      source's own depth, and **the original `.flac` must be byte-identical afterwards**.
- [ ] Buffers-panel Reload (Ctrl+L) on the FLAC reloads rather than silently doing nothing.
- [ ] Launch with a FLAC as the command-line argument.

### Export to FLAC / MP3

- [ ] File ▸ Export on a stereo 44.1 kHz buffer. Cycling Format rewrites the file name's
      extension, and the third row swaps between Depth and Bitrate.
- [ ] Export FLAC at 16 and 24 bit. Verify with `flac -t` (no warnings) and `ffprobe`, and
      **re-open the exported FLAC in this app** — that round trip is what broke during
      development.
- [ ] Export MP3 at 128 and 320 kbps; check the bitrate with `ffprobe` and listen.
- [ ] Open a 30-channel buffer: the dialog shows the blocker and dims Enter.
- [ ] Open a 96 kHz stereo buffer and pick MP3: it must block naming Resample, not fail on
      Enter. FLAC at 96 kHz is fine.
- [ ] After exporting, the source buffer keeps its own path and stays dirty if it was — export
      is a copy, not a save.

### Large files: RF64 and the streamed read-only mode

Needs a real >4GB take, or one generated with
`python3 tools/make_rf64_fixture.py <path> --channels 56 --gb 30` (~30s to write, needs the disk
space). **Run a release build** — the pyramid build is many times slower in debug.

- [ ] `xxd -l 16 <file>` on the generated fixture: first four bytes are `RF64`, and the chunk at
      offset 12 is `ds64` (not `JUNK`). A fixture under 4GB should stay `RIFF`/`JUNK` instead.
- [ ] Launch with the 30GB file as the **command-line argument**. A "Reading" panel appears
      naming the file, its channel count and GB scanned, with a bar that visibly moves. It must
      never look frozen. (~53s for 30GB on NVMe.)
- [ ] The waveform then draws with `[streamed, read-only]` in the title and `ch 1-6 of 56`.
      Watch peak RSS (`/usr/bin/time -v` on Linux, `-l` on macOS): **~1.1GB for a 30GB file**,
      not 30GB.
- [ ] Open the same file from the **Files panel** — identical behaviour. Both routes must gate.
- [ ] Zoom from fully out to sample level and back, scrolling with `,`/`.` across several
      channel windows. No stutter, and **RSS stays flat** — the window cache must not grow.
- [ ] Press Ctrl+X, Ctrl+V, Ctrl+S, Ctrl+N, `m`, `h`. Each must show a dialog naming the
      action and the buffer size, saying it is read-only and streamed. Nothing may appear to
      work-but-do-nothing. **Space must not** — playback is allowed here.
- [ ] Press Space: audio plays, folded to stereo, starting within a second. Let it run a minute.
      No dropouts, stutters or clicks, and **RSS stays flat** — the read-ahead ring is bounded, so
      playing a 30GB file must not grow memory at all. Scroll and zoom while it plays: the render
      and the reader share the file handle, and neither may stall the other.
- [ ] Seek by clicking somewhere far away mid-playback. Audio follows within a moment and does not
      keep playing the old position underneath. Do it a dozen times quickly — no runaway threads
      (watch the thread count), no growing memory.
- [ ] Select a range, press Space: it plays the selection only. Turn on loop (`l`) and play: it
      wraps cleanly and the playhead jumps back with it.
- [ ] Process ▸ Remove Empty Channels at -48 dBFS. On the generated fixture it removes 48 of 56
      and the title becomes `ch 1-6 of 8`. The message must **not** claim it is un-undoable.
- [ ] **Ctrl+Z** — the title returns to `ch 1-6 of 56` instantly (no re-read, no progress panel),
      and **Ctrl+Y** takes it back to 8. Cycle a few times. Watch RSS: it must not move, since no
      sample data is copied either way.
- [ ] After the undo, the restored channels must draw *their own* waveforms — the fixture's
      channels 5 and 6 are digital silence, so those panes are correctly blank while 1-4 are not.
      If two panes look identical, or a channel that had signal is now blank, the pyramid and the
      channel map have got out of step.
- [ ] After the removal, the surviving panes must show real signal (all 8 kept channels have
      content in the fixture).
- [ ] File ▸ Export Channels on the trimmed buffer. Four stereo pairs, ~1.07GB each, ~50s.
      Watch read throughput while it runs: it must be **one pass** over the source (near disk
      speed), not one pass per output file.
- [ ] Spot-check an exported pair against the source with `ffprobe`, and open it in this app and
      in Reaper. It must be a plain `RIFF` WAV (each output is under 4GB here).
- [ ] Skim the Files panel over the 30GB file with Audition on. It must **not** try to play it —
      that would decode 30GB into RAM.
- [ ] A file just under `max_resident_mb` must still open fully editable, with no
      `[streamed, read-only]` marker and every command working. Nothing that worked before may
      have become read-only.
- [ ] Set `max_resident_mb = 1` in the config and open a small file: it takes the streamed path,
      which is the cheap way to re-run everything above without a 30GB file.

### Channel window: scrolling, and filling a tall terminal

Needs a file with more channels than fit on screen — `all215941.wav` (58ch) or any
`make_rf64_fixture.py` output. **Do this in graphics mode** (`g` toggles it); the crash below
only happened there.

- [ ] Spin the mouse wheel hard over the waveform, and hold `.` / `>` down. The channel window
      must scroll smoothly to the last channel and back with **no panic**. This crashed with
      "index out of bounds: the len is N but the index is M" — and note it needed a *fast*
      scroll: one pane at a time never triggered it, because the jump has to exceed the number
      of panes on screen.
- [ ] Same again with `,` `<` `>` and the wheel in both directions, and while a dialog is open
      and then closed.
- [ ] After scrolling, each pane must show *its own* waveform — compare a channel's shape
      before and after scrolling away and back. Two panes showing the same trace means the
      per-channel image state got mixed up.
- [ ] Maximise the terminal (or use a tall window). The waveform panes must **fill the height**
      — no large empty band under the last pane — and more channels appear as it gets taller
      (`ch 1-9 of 58` rather than always `ch 1-6`). At a normal height it must still show 6.
- [ ] Shrink the terminal back down: the count returns to 6 and nothing overlaps.

### Dialogs

- [ ] Open Normalize (`^n`), Gain (`^g`), Resample (`^e`), Rename Buffer (`^r` in Buffers),
      Open Directory (`^o` in Files) and Process ▸ Remove Empty Channels. **Every one** must
      show a hint row — `Enter:apply  Esc:cancel` or similar — with a **blank line above it**,
      and the key names (`Enter`, `Esc`) must be peach while their labels are not.
- [ ] Click the hint row of one of those dialogs: it must submit, as it does in every other
      dialog.
- [ ] File ▸ Export on a 44.1 kHz stereo buffer, then Tab and ←/→ to cycle Format between FLAC
      and MP3 several times. The dialog must **not change size or move**, and `Format:`,
      `Depth:`/`Bitrate:` and `File name:` must all start in the same column with their values
      aligned in another.
- [ ] Repeat on a 96 kHz buffer, where MP3 shows a two-line blocker: still no resize, and the
      hint row must remain visible at the bottom.
- [ ] Menus: every entry that opens a prompt ends with `...` (Save As…, Export Channels…,
      Normalize…, Remove Empty Channels…, Resample…) and entries that act immediately do not
      (Reverse, Trim, Technical Fades, Extract Pitch Curve).
- [ ] The toolbar shows no button without a shortcut beside it — `rmEmptyCh`, `expChannels` and
      `export` are gone from it and live in the menus only.

### Large files: loading, cancelling, and scroll performance

- [ ] Open a >4GB file. The "Reading" panel must show the file name, channel count, GB scanned,
      a moving bar, the full sentence "Too large to hold in memory — building the waveform
      overview." (**not** cut off), a blank line, and `Esc:stop loading`.
- [ ] Press **Esc** part-way through. Loading stops within a second or so, the buffer is
      *closed* (back to "No file loaded" or the previous buffer), and a dialog says
      "Stopped loading <name>." Re-opening the file must then work normally.
- [ ] Let one finish, then scroll and zoom continuously — arrows, PageUp/PageDown, `,`/`.`.
      It must feel **immediate**, not sluggish. A redraw of an unmoved view reads nothing from
      disk at all, and moving the view reads at most one window.
- [ ] Zoom all the way in to sample level and all the way out, repeatedly. Watch RSS: it must
      stay flat — the window cache is bounded and must not grow.
- [ ] Compare the same audio both ways if you have a file near the budget: open it normally,
      screenshot, then set `max_resident_mb = 1` and open it streamed. The waveforms must look
      identical.

## Praat processes (praatAudioTools)

Requires `praat` on `PATH` (or `praat_bin` set) and the `third_party/praat-audiotools` submodule
initialised. Automated coverage exists (`cargo test praat`, plus the env-gated
`TUI_WAVE_PRAAT_SMOKE=1` catalog run), but these exercise the terminal and audio-device paths
tests can't.

- [ ] `Ctrl+P` → the Domain column lists **Praat** after Time-domain and Spectral; selecting it
      fills the Groups column with the plugin's own groups (Distortion, Reverb, Time/Granular, …).
- [ ] With `cdp_dir` unset or wrong but Praat installed, `Ctrl+P` still opens the **browser**,
      not the CDP setup prompt — a Praat-only user must not be locked out.
- [ ] Conversely, with neither CDP nor Praat available, `Ctrl+P` opens the CDP setup prompt.
- [ ] Apply a simple process (Distortion → Hard Clip) to a selection, then to a whole file —
      the result splices in and `Ctrl+Z` restores.
- [ ] Preview on the same process plays the result without committing it; Apply straight after
      an unchanged Preview is instant (it splices the cached audio rather than re-running).
- [ ] A process that changes the sample rate reports that it cannot be spliced, rather than
      splicing audio that plays at the wrong speed.
- [ ] A failing process (e.g. a stereo-only one on a mono file) shows Praat's own error text —
      including the `Error:` line and the script line number — in the scrollable output viewer.
- [ ] `Esc` during a run cancels it and returns to the parameter form.
- [ ] A Vector Chain process (e.g. Vector Chain → chain 2) completes. This is the one that
      proves the redirected preferences directory works: those scripts call sibling scripts, and
      without it they fail with `Cannot open file ".../plugin_AudioTools/..."`.
- [ ] Confirm nothing was written to your own Praat preferences folder (`~/.praat-dir` on Linux):
      the symlink belongs under `~/.config/tui-wave/praat/` instead.
- [ ] De-initialise the submodule (`git submodule deinit third_party/praat-audiotools`) and run a
      Praat process — the error names `git submodule update --init` rather than saying the path
      is merely wrong. Re-init afterwards.
- [ ] A two-Sound process (Filter/Color → Spectral Morph) offers a second-buffer picker with two
      files open, and refuses with "no second input buffer" if nothing is picked.
- [ ] Scripts that play their result do so audibly and the run takes as long as the audio. This
      is expected — Praat's playback cannot be suppressed from outside the process.

### Praat pictures

Needs a terminal with kitty or Sixel graphics (not tmux/screen — the picker refuses those) and
graphics mode on. Everything here is outside what pyte can check: whether a bitmap actually
reached the terminal is the whole question.

- [ ] Tick `Draw_visualization` on a Distortion process (Hard Clip draws four panels) and press
      Preview. The figure appears in its own popup, legible — axis labels and the small footer
      text readable, not a smear.
- [ ] The popup's border hugs the figure rather than framing a wide empty gutter beside it. Check
      both a wide figure and a squarer one.
- [ ] `Esc` from the picture returns to the **parameter form**, with the preview still marked
      fresh (`[Preview ✓]`), and Apply straight after is instant. `Enter` does the same.
- [ ] Dismissing the picture does **not** stop the preview audition that is still playing.
- [ ] Apply with the toggle on: the edit commits, the picture shows, and dismissing it lands on
      the edited waveform with `Ctrl+Z` still able to undo.
- [ ] Leave the toggle off: no popup at all, and the run is no slower than it was before.
- [ ] Turn graphics mode off and reopen a drawing process: its `Draw_visualization` row is
      **greyed**, Space and clicking it both refuse to flip it, and the dialog's message line
      names the parameter and the fix. `Play_result` on the same process still flips normally.
- [ ] Turn graphics mode back on and the same row is live again.
- [ ] With a toggle already on (from a preset) and graphics off, the run still works: the popup
      says a picture was drawn, names its pixel size, and says graphics are off — not an empty box.
- [ ] A process whose sample rate is refused still shows its picture; dismissing it reveals the
      rate-refusal message behind it.
- [ ] Resize the terminal very small with a picture up — no panic, no overflow.


## Airwindows processes

No prerequisites — the effects are compiled in. Automated coverage is unusually good here
(`cargo test airwindows` instantiates and renders all 500 in-process), so these checks are only
for what tests cannot reach: the terminal, the audio device, and how the tail behaves against a
real file.

- [ ] `Ctrl+P` → the Domain column lists **Airwindows** last, after Praat; selecting it fills
      the Groups column with Chris Johnson's categories (Ambience, Amp Sims, Bass, …) and the
      process list with that group's effects.
- [ ] Every row in the browser carries a pale backend tag — `[cdp]`, `[pr]` or `[air]` — and
      exactly one. No row is unmarked.
- [ ] With **neither CDP nor Praat installed**, the Airwindows domain still works end to end.
      This is the one backend that cannot be unavailable, and it is worth confirming on a
      machine that has neither.
- [ ] Open a process (Brightness → Air4). Each parameter shows `0.0 - 1.0`, and beside it,
      dimmed, the effect's own reading of the value. **Type a new value and the reading tracks
      it** — this is asked of the running effect every redraw, so a stale figure means the
      memoisation key is wrong.
- [ ] Preview is effectively instant — no visible "Running" step for a short selection. Compare
      against a CDP process on the same selection to feel the difference.
- [ ] Apply to a selection and to a whole file; `Ctrl+Z` restores both.
- [ ] `Esc` during a long run (a multi-minute selection through a reverb) cancels and returns to
      the parameter form.

### Channels

- [ ] A **mono** buffer through any effect comes back **stereo**, and `Ctrl+Z` returns it to
      mono. Try it with a reverb (Reverb → Galactic), where the point is audible: the mono
      source should acquire a genuine stereo image.
- [ ] A buffer with **three or more channels** states the refusal in the dialog the moment it
      opens, with Apply and Preview dimmed. Nothing runs. Check this on a real multichannel take,
      not just a 3-channel test file.

### Reverb tails

The thing to listen for is that a decay is no longer chopped off at the edge of the selection.

- [ ] Select the **last few seconds** of a file and apply Reverb → Galactic. The file gets
      **longer** and the tail decays away naturally instead of stopping dead.
- [ ] Select a phrase in the **middle** of a file and apply the same. The file length is
      **unchanged**, nothing after the selection shifts in time, and the tail rings out over the
      audio that follows rather than replacing it.
- [ ] With markers placed after that mid-file selection, confirm they have **not moved**.
- [ ] With markers after an end-of-file selection that lengthened the buffer, confirm they moved
      with their audio rather than being scattered.
- [ ] Apply a **saturator** (Saturation → Density) and confirm the file length is unchanged —
      only effects with a decay should lengthen anything.
- [ ] Apply a **console or tape** effect, which adds a constant noise floor by design, and
      confirm it does not append many seconds of hiss. The tail threshold is relative to the
      output's own peak precisely so these terminate.
- [ ] `Ctrl+Z` after any of the above restores both the audio *and* the original file length.
