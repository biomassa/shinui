# Hands-on test checklist

Features built recently that were checked only on a virtual display (no sound, no real
dialogs). Each line: what to do → what should happen. **(P)** marks a decision you made quickly
in the gui_blocking review and planned to refine while testing.

## Many channels (I)
- Open a file with many channels → lanes fill the window, at least 96 px each, then scroll.
- View ▸ Taller / Shorter channels, Ctrl+Shift+Up / Down, Ctrl+Shift+wheel → lane height changes
  (24–2000 px), kept per open file.
- `,` / `.` move one channel, `<` / `>` one page; also in the View menu.
- Each lane's gutter shows "Ch n" (the original number, also after removing channels).

## Large files (J)
- Set Settings ▸ Memory limit low (or open a file bigger than it) → the file appears at once;
  "Reading <file>… n%" with a bar and Cancel; other files stay usable.
- Cancel → the file closes, the previous one is active.
- File list says "streamed, read-only"; status bar "Streamed, read-only".
- Navigation, zoom, selection, playback (incl. loop) work.
- Edit keys (e.g. Ctrl+X) → greyed; the key shows "Cut doesn't work on a streamed file…".
- Process ▸ Remove Empty Channels → removes empty channels; Ctrl+Z / Ctrl+Shift+Z work.
- Save As → writes a new file and reopens it (fully editable if it now fits); Save As onto the
  same file → "Can't save over the file being read. Pick another name."
- File ▸ Export Channels → writes the chosen mono / pair files.

## Files and buffers (K)
- Sidebar tabs OPEN n · BROWSE · PROCESSES.
- BROWSE: ↑ parent, path, Choose…; Filter; folders and WAV/FLAC/AIFF only (no hidden files);
  rows show rate · depth · channels · length; starts at the last folder.
- Keys in BROWSE: Up/Down, Home/End, PageUp/Down, Enter / double-click opens, Backspace parent,
  F2 rename, Delete → "Move <name> to the Trash?", A audition, typing filters.
- Audition on → the selected file plays after resting 300 ms; Space stops. **Listen for it.**
- Right-click a BROWSE row: Open · Rename · Move to Trash · Show in File Manager (opens your
  file manager on the item — not testable on the virtual display).
- OPEN: right-click Save · Save As… · Rename · Reload from Disk · Close · Move to Trash; F2,
  Delete; Up/Down switch files; Filter appears from 8 open files.
- Rename an open file → renamed on disk with its .headstails; Reload from Disk on an edited file
  asks first, clears undo.
- Clicking the waveform takes focus off the lists (Delete then deletes the selection).

## Pitch curves and formants (L)
- Process ▸ Pitch and Formants ▸ Extract Pitch Curve → "<file> pitch" row under the file.
- Click it → curve over the dimmed waveform, table on the right. Drag points (time and Hz),
  double-click adds, right-click removes, drag to the bottom edge = no pitch ("—" in the table).
- Ctrl+Z / Ctrl+Shift+Z undo the curve, Delete removes the selected point (never the audio),
  Esc = Done; audio edit menus are greyed while it's open.
- Transform… → pick one → Preview (dashed) → Apply (one undo step). Loaded curves: greyed with
  "Transforms need a curve extracted from audio."
- Save Curve… / Load Pitch Curve… (text breakpoints). **Not checked yet.**
- Extract Formants (Pitch Bands)… / (Frequency Bands)… → band panel → "<file> formants" row
  with a heat map. **Frequency Bands not checked yet.**
- Freeze Formant Snapshot at Cursor → "<file> @ m:ss.t" with an envelope line (reuses
  formants covering the cursor; otherwise extracts them first).
- Process panel of Formants Put → choice of formant rows; with none: "Extract formants first…".
  **Apply not checked (only Preview).** Oneform Put **not checked.**
- Psow Stretch etc.: drop-down "Detected" / a curve from OPEN.
- Closing an edited curve or quitting asks "Save changes to <name>?".
- Node window: Pitch and Formants group (Extract Pitch, Extract Formants, Formant Snapshot, the
  17 transforms); green / mauve / dashed-mauve cables; small graphs on nodes after render;
  Output → row in OPEN. **Not checked: a transform node, a curve cable into a setting,
  Formants Put rendered, Formant Snapshot, Input from OPEN or a curve file, saving and reopening
  a patch with these nodes.**

## Head and tail marks (F)
- H adds at the cursor (at the mouse when the cursor already has one), Shift+H deletes the
  nearest; orange dashed lines, labels H1 / T1… below the marker flags.
- Drag a mark (line or label) → moves, snaps with Snap on; right-click label ▸ Delete.
- Markers ▸ Clear Head/Tail Marks, undoable.
- A DISTMORE process with too few pairs → "Needs 2 head/tail pairs; n found. Add marks with H.",
  Apply and Play preview greyed. **Check a scramble mode too.**
- Marks survive save / reopen (.headstails file).

## Recorder (merged from its own session)
- File ▸ Record… (Ctrl+Shift+R; Reverse keeps Ctrl+R), Arm input (Shift+R), R start/stop.
- **Record for real**: meter, monitor, count-in, stop after, takes into a new or open file.
- Greyed on streamed files and while a curve or formant view is open.

## UPIC Draw Synthesis
- Arcs editor: Play arc renders and plays only the current arc. **Listen.**
- Keep individual arcs + Apply → "UPIC Draw Synthesis" plus one "– arc N" file per arc; the main
  result is the active file afterwards.

## Spatial Trajectory Painter
- Speaker array: Trajectory editor with "Position (channel)", channel marks, map of speakers on a
  line (Ring: circle, wraps past N).
- Ambisonic: Azimuth (Front/Left/Right/Back), the shorter way round across ±180, optional
  Elevation, map on a circle; fields switch with the representation.
- Preview plays the stereo monitor. **Listen: does the motion read correctly?**
- Apply → multichannel file (8 ch line, or 4/9/16/25/36 ch ambiX).

## gui_blocking review (P)
- CHORD DETECTION: Preview shows chords dashed on the waveform; Report section; "Add chord
  markers" adds them as markers (undoable). **(P)**
- Pitch Loop Finder: Preview shows "Loop N" / "Repeat N" dashed; "Add loop markers" adds them.
  **(P)** **Not driven in the app yet.**
- Scala Scale Auralizer (no file needed): Scale drop-down lists 12/19/22/31-EDO, Just 5-limit
  (12), Pythagorean (12), Just 7-limit (7), Partch 43, then your loaded files, then
  "Load .scl…" / "Remove from list". **Load a .scl of yours**; it stays in the list after a
  restart; "Remove from list" takes it out; a loaded file you delete drops off. Mode ▸ A/B
  compare shows "Compare with". **Listen**: do the scales sound right (A, then B)? Apply →
  new file. Bundled ratios are **(P)**.
- Sonic Syntax: Preview shows "Phrase N" dashed; "Add phrase markers" adds them. Tick
  Extract_segments_as_sounds → button reads "Add markers and open phrases"; it adds the
  markers and opens <file>_phrase1, _phrase2… behind the source file, which stays active.
  **Try Fully Adaptive mode on real speech/music** (on a synthetic signal it found no pauses;
  Manual worked). **(P)**
- Chladni Resonance Lab: "Open in Praat" opens the lab in Praat's own window with the selection
  (also with no file open). **(P)**
- Score-related scripts (OM Score Transformer, Pitch Contour Graphic Score, Formant to MusicXML)
  are excluded for now: they should not appear in PROCESSES.

## General
- Process panel notes that sit after a settings page's last field now end that page.
- Submenus open by click and by the Right key.
