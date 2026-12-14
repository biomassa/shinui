# Hands-on test checklist

Features checked only on a virtual display (no sound, no real dialogs), from M1′ A on. Each line: what to do → what should happen. **(P)** marks a decision you made quickly
in the gui_blocking review and planned to refine while testing.

## Save (A)
- Save (Ctrl+S) keeps the file's own format; Save As… (Ctrl+Shift+S): system dialog first, then
  the "Save As" panel (Format 16 / 24 / 32-bit float, Dither greyed at 32-bit float).
- Save All (Ctrl+Alt+S): asks Save As for never-saved results and FLAC/AIFF sources (same name,
  .wav); Cancel skips one and leaves it marked.
- Close / quit with changes: "Save changes to “<file>”?" and "<n> files have unsaved changes."
  (Save / Save all, Don't save, Cancel). **Real dialogs not driven on the virtual display.**

## Export (B)
- File ▸ Export…: FLAC (Depth 16/24) or MP3 (Bitrate 128–320); a file with more than 2 channels
  or an MP3-illegal rate shows the reason instead of Export. **Open the exports in another
  player.**
- Export Regions… (Ctrl+Shift+E, greyed without markers): Folder, Subfolder, Base name, Depth,
  Dither, Limit length, Normalize, Fade in / out; "<n> regions → <base>-001.wav …".
- Export Channels…: rows "Ch n" Mono / Skip / Pair with next.
- Existing files: "<n> files already exist in <folder>. Replace them?"; done: status bar
  "Exported …".

## Edit (C)
- Cut / Copy / Paste / Delete, Copy to New File (Ctrl+Shift+C), New File from Left / Right
  Channel; markers move with the audio.
- Paste between files with a different rate or channel count → "Paste" panel (Resample / Paste
  as is, a "Ch n ←" row per channel). **Listen to a resampled paste.**

## Built-in processes (D)
- Process menu: Reverse (Ctrl+R), Trim (Ctrl+T) apply at once; Normalize (Ctrl+N), Gain (Ctrl+G),
  Fade In / Out, Technical Fades, Mix to Mono (Ctrl+M), Mix Multichannel to Stereo, Resample,
  Remove Empty Channels, Remove DC Offset, High-Pass Filter, Auto-trim Silence.
- Range ones: auto-preview, Play preview, A/B, Apply to Selection / New buffer. **Listen to
  previews and A/B.**
- Whole-file ones (Resample, Remove DC, Remove Empty Channels): no preview, "Acts on the whole
  file."
- Every result undoes with Ctrl+Z.

## Markers (E)
- M inserts "Marker N" (at the mouse when the cursor already has one), Shift+M deletes the
  nearest, [ ] jump, { } extend the selection; drag flag or line (snaps with Snap on);
  double-click the flag renames; right-click ▸ Rename… / Delete.
- Double-click in the waveform selects between markers.
- T: markers at transients; + / − threshold ("Transients <n> dB" in the status bar); / and \
  rising edges.
- Markers survive save / reopen (WAV cue chunks), also in another program that reads them.

## Navigation, view and playback (G, H)
- Left/Right one column, Alt+Left/Right one sample, PageUp/Down a screen, Up/Down zoom time,
  Home/End; Shift + those extend the selection.
- Shift+Up/Down and Alt+wheel zoom amplitude; View ▸ Fit amplitude to peak (A); Time ruler;
  Gradient.
- Edit ▸ Snap to zero crossings (Z); Play ▸ Loop (L) and the Loop button; Cursor follows
  playback (I); View follows playback (F). All remembered after a restart.
- **Listen**: loop seams, and a multichannel file's stereo fold (odd channels left, even
  right, level by √ of the live channels, limiter).
- Waveform drawing: smooth and exact at every zoom level.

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
- Curve and formant rows in OPEN: F2 renames, Delete and right-click work. **Not checked yet.**
- Table edits in the curve editor. **Not checked yet.**
- Node window: Pitch and Formants group (Extract Pitch, Extract Formants, Formant Snapshot, the
  17 transforms); green / mauve / dashed-mauve cables; small graphs on nodes after render;
  Output → row in OPEN. **Not checked: a transform node, a curve cable into a setting,
  Formants Put rendered, Formant Snapshot, Input from OPEN or a curve file, a file Input that
  isn't open, saving and reopening a patch with these nodes.**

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
- **By ear**: Monitor, the count-in tick.
- **Unplug the input mid-take** → the "input lost" card.
- Mono Left / Right / Mix from a stereo input (unit-tested only).
- Kill the app mid-take → the recovery card on the next start, Open.
- Known follow-ups, not fixed: Undo/Redo don't update the editor's selection; keys are ignored
  while a panel field has focus.

## UPIC Draw Synthesis
- Arcs editor: Play arc renders and plays only the current arc. **Listen**, also to the full
  preview.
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
- Peephole Montage: with no markers in the selection (or file) → "Needs at least one marker. Add
  markers with M.", Preview/Apply greyed. Add markers → preview; each marker becomes a window
  (Window_length), joined in order → new file. Montage_style shows its own rows (Unreliable
  narrator: UN_*; Microscope: Microscope_*); Asymmetric_windows shows Pre/Post_length;
  Output_gain_handling "Peak to target" shows Peak_target. Random_seed 0 = new each run.
  **Listen.** Moving a marker re-renders the preview. **(P)**
- Stochastic Composer (native panel): Choose… a folder of WAV/FLAC/AIFF → "n recordings · m
  skipped", a candidate; ▶ Candidate / Local / Global / Composition play, ■ Stop stops;
  Auto-audition plays each new candidate; Accept adds it to the list (a new candidate follows),
  Reject draws another, Undo last removes the last; Transition_gap_ms / Edge_fade_ms change
  what you hear; Against the selection mixes the selected sound in auditions only; Finish →
  "Stochastic_Composition_New_Voice" with the accepted recordings; New session clears.
  Closing and reopening the panel keeps the session. **Not checked by hand at all (folder
  dialog); listen.** **(P)**
- Spectral Inharmonicity Analyzer: String / General / Bell Analysis → Preview gives the Report
  (and the picture with Draw_report), no Apply, no Play preview / A/B (Space does nothing). Bell Analysis shows "Bell analysis options";
  Bell Synthesis / Resynthesis shows "Bell synthesis" with Standards (resets the page) and Apply
  → new file. Export_files writes into Output_directory (empty = your home folder). **Listen** to
  the bells; check the report numbers on a real piano/bell note. **(P)**
- Gestural Correspondence: "Add folder…" under Corpus_A_folders and Corpus_B_folders (× removes a
  folder); with either empty, "Add a folder for Corpus A./B." greys Preview/Apply. Apply → a new
  stereo file. Advanced settings page always there.
- Gestural Interplay: Voice folders list (2–4, A first; "Add at least 2 voice folders."); pages
  "Matching and timing" and "Mix and output"; Export_files on without an Output folder → "Choose
  an export folder, or turn Export_files off."; Create_voice_Sounds → Apply opens "Gestural
  Interplay" and "Gestural Interplay – voice A", "– voice B"… and ends on the mix **Not checked by hand (folder
  dialog); listen.** **(P)**
- Kotoński FSM Event Generator: runs with nothing open (Synthetic material); one settings page at
  a time: Etude planner (Etude), Microstructures montage, AELA planner (Aela), Legacy FSM engine
  (Sparse / Dense / Custom, or profile Legacy); Creative extension adds rows on AELA/Etude.
  Preset ▸ Factory ▸ Sparse fills the Legacy page; editing a row there switches to Custom.
  Sound_source "Selected Sound object" uses the selection; with nothing open: "Open a file to use
  as source." Research_report Full → Report section. **Listen.** **(P)** Apply with "Selected Sound
  object" makes a file (until 2026-12-12 the app refused it: "needs 0 input(s); 1 given"). **(P)**
- Any Praat process with a factory preset that sets a choice row: the choice shown now matches
  the preset (it was one option too far before 2026-12-11).
- Chladni Resonance Lab: "Open in Praat" opens the lab in Praat's own window with the selection
  (also with no file open). **(P)**
- Audiovisual Sonification: "Open in Praat" → its setup page in Praat; Run → animation with
  sound. Ikeda audiovisual: settings in the panel, "Open in Praat" runs the study in Praat's
  window. **Watch and listen.** Quit Praat, then Open in Praat again → must still work (this
  failed before a fix). A process with no settings shows no preset bar (Audiovisual
  Sonification). **(P)**
- Universal Audio I/O is left out: it should not appear in PROCESSES.
- Spatial Dramaturgy Composer: "Dramaturgy and behaviour" and "Mapping" sections; Mapping rows
  change with Spatial strategy and (on Auto, Archetype mode) with Archetype; editing a row sets
  Spatial strategy to Custom mapping. Draw mode (shown as "Draw (a curve over the waveform)") → "Dramaturgy curve" row, drawn over the waveform
  (0 calm … 1 maximal), starts as an arch. Output Stereo / Quad / 8-ring / custom ring / ambiX →
  new file with that many channels. **Listen** to the stereo result and the motion. **(P)**
- Score-related scripts (OM Score Transformer, Pitch Contour Graphic Score, Formant to MusicXML)
  are excluded for now: they should not appear in PROCESSES.
- Bolero Delay Machine (offline only): a render of b.wav (Apply → new file, stereo). Compositional
  preset "Competing Memories" → Playback_preset Undercurrent, Range_s 37, Interval_s 11.3;
  editing Range_s → Manual. Standards on a page resets it. Structure "Continuous delay" with
  Independent Delays and Compositional_process Forgetting → the script's warning in the panel,
  Apply greyed; Standard again → Apply back. Advanced ▸ "Open the repetitions as files" → one file
  per repetition ("… – repetition 1" …) beside the result. Match Source / Fit to Target → "If the
  duration conflicts" row; the Report says when it applied. **Listen.** **(P)**
- CorpusMosaic: with no corpus folder, "Choose a corpus folder." and Apply greyed. Choose a
  folder of WAVs → Apply makes "b – CorpusMosaic". Preset menu ▸ Factory ▸ Granular Scatter →
  the "Preset parameters" page shows 35 / 75 / 0.15 … −38. Stereo_comparison on → a second file
  "b – CorpusMosaic – comparison" (stereo). **Listen.** Needs the venv with librosa. **(P)**
- GranularNavigationEngine (nothing needs to be open): "Choose a folder of audio files." and
  Apply greyed until a folder is picked; then a preview, a Report, and Apply opens a new stereo
  file. Spatial_preset Slow Panorama → Width 1, Inertia 0.85; editing one → Custom. Draw_visualization
  → a picture. Needs the venv with PyTorch. **Listen.** **(P)**
- PlayMultichannel: open a file with more than two channels. "Sound: <name>   (N ch, rate Hz,
  duration s)" above the rows; Device lists the cards ("System default" first). Apply → the
  selection plays on the chosen card with all its channels ("Playing…"); Apply reads Stop,
  and Stop ends playback at once; afterwards "● Played" and a Report. Close and reopen the panel:
  the device is kept. A selection longer than 2 minutes plays to the end with no question.
  Changing a row while it plays stops it. **Listen.** **(P)**
- MatterGestureBridge: "Matter sound file" at the top; "Choose a Matter sound file." and
  Apply greyed until a file is picked. The picker lists wav/flac/aif/aiff/ogg ("All files" as
  the second choice). Preset menu ▸ Factory ▸ Crystalline trace → Griffin_Lim 80, Freeze 0.1,
  Gesture 0.8 …; editing a row → "Preset: Default". More_options on → "Analysis ranges" page.
  With a long Matter file: a preview and a Report ("=== Matter Gesture Bridge complete ===").
  Reuse cache on → the second run on the same Matter is faster. Draw_visualization on → a
  picture. **Listen.** **(P)**
- Rhythmic Imprinting, nothing open: Rhythmic_source Generate, Imprint off → only Rhythmic_model,
  the two toggles and Random_seed, and a page "Generate: Motivic Development" (changing the model
  changes the title); Standards resets its seven rows. Apply → a new file with the rhythm, a
  picture and a Report. Imprint on, with a file open → the matching rows and Keep_generated_rhythm_as_Sound
  show; Apply → the result and "RI_Rhythm_…" as a second file (none with Keep off). Rhythmic_source
  Existing Sound A → Driver_A_is ("The selection" / "The second input") and a Second input picker;
  pick a second file → the Report's A and B lines name the two files, swapping Driver_A_is swaps
  them. Imprint off there → the note "Rhythmic_source is 'Existing Sound A' and …" and Apply
  greyed. Matching_method Compare all three (Preset Manual) → three files "<B>_by_<A>_RI_hybrid…",
  "…acoustic…", "…cnn…". A second run on the same files is faster (engine cache). **Listen.** **(P)**
- A process whose script has a default internal preset opens with that preset's values in the
  rows: Rhythmic Imprinting → Segmentation_sensitivity 0.7, Minimum 0.045, Maximum 0.7, Matching
  Acoustic (Pulse Lock). Pick another Factory preset, then "Preset: Default" → those values again.
- SelfReflectiveFeedback: rows Stage, Max_iter (1–20), Default_iter (1–20), heading "After
  Default_iter iterations" with Next_action (Continue automatically / Stop — keep current
  result), Tolerance (0.005–0.20), Debug. Stop → the Report ends "Iterations: <Default_iter>",
  "Stop reason: user_stop"; Continue → more iterations. Apply opens a new file; Stage 4-Channel
  Canon gives four channels. Debug on → the Python command lines in the Report. **Listen.** **(P)**
- VoidMosaic (nothing needs to be open): "Choose a corpus folder." and Apply greyed until a
  folder is picked. The rows open with Standard Mosaic's values (Target 10 s, Grain 250 ms …);
  Preset menu ▸ Factory ▸ Deep Drone Mutation → 30 s, 800 ms, 75 % …. With a folder of audio
  files: a preview, a Report ("=== COMPLETE ==="), Apply opens a new stereo file.
  Draw_visualization → the void map picture. Needs the venv with librosa. **Listen.** **(P)**
- Wave Gesture Path Performer (nothing needs to be open; needs a Genki Wave ring or another
  BLE-MIDI controller sending CC 1/2/3): "Choose a corpus folder." and Record take greyed until
  a folder is picked; no preview runs while you change rows. Record take → "Recording take…"
  with "Take 1: starting in 3...", then "Take 1: RECORDING (8.0s)", "Take 1: recording
  finished."; the button reads Stop meanwhile, and Stop ends the take. Then "● Take
  recorded", a figure and a Report, and the take opens as a new file "Wave Gesture Path
  Performer"; with Auto_play on it plays. The rows (the folder too) stay as they were. Record
  take again → another file. The note "Tilt = sound path | Pan gesture = timbral-path scrub |
  Roll = volume" under the rows. **Listen.** **(P)**
- A generator (e.g. Rhythmic Imprinting with Generate only, or VoidMosaic): after Apply opens
  its file, the panel's rows keep your settings.
- Page toggles (90 processes: Advanced_settings, Show parameters, Edit_details …): the toggle is
  a row again, with the script's default (most off). Its page shows only while it is ticked,
  e.g. Basic Mirror: Edit_details on → the Details page, already open; off → gone, and the result is the
  script's own defaults. Where the script opens the page for another reason it shows then too:
  Creative Convolution / Velvet Reverb / FDN / Anti-Similarity / Fractal Hologram / CorpusMosaic
  with Preset Custom, Mastering Maximizer with Mode Custom, Artificial Room with Room_preset
  Custom, Spatial Dramaturgy's Mapping with Spatial strategy Custom mapping, Bolero's Advanced
  with Playback_preset "Custom - Advanced Settings" and its Offline page with Offline_duration
  not Natural. Stereo_Mixer's gains 5-8 page: Preset Custom, more than 4 inputs and the
  toggle. HierarchicalRecomposition's preset page: a preset other than Custom and the toggle.
  Spectral Inharmonicity's Bell options: Bell Analysis and the toggle. Kotoński: its engine
  pages need Advanced_settings too. A "Show…" toggle never draws a picture. Bolero's "Open the
  repetitions as files" is on its main rows.
- Corpus Concatenative Codec's Contour file picker lists .txt files ("All files" as the second
  choice).
- LatentSTFTDecoder: no Details page at first. Edit details on → "Details - Latent STFT
  Decoder"; Processing Fast → Latent_size 6, Epochs 15, Vae_freq 16, Vae_frames 8; STFT Spectral
  → N_fft 1024, Hop_length 256, Patch_frames 64; editing Latent_size → Processing Custom, and the
  page stays with Edit details off; Deep with STFT not Custom → page and its headings gone. A
  preview and a Report ("=== COMPLETE ==="). Draw_visualization on → a picture. Needs the venv.
  **Listen.** **(P)**
- FluidEventFields: a named preset → preview and a Report ("Events detected …"); no pages.
  Preset Custom → the four pages "Custom 1 of 4: Analysis" … "Custom 4 of 4: Output"; changing
  Field type changes the preview. Draw_visualization on → a picture under the preview.
  **Listen.** **(P)**
- Envelope Editor: open a mono file → four rows (Pan, Pitch (st), Intensity (dB), Filter (Hz)),
  a preview. A row opens the editor: four lanes over the waveform with the script's labels; the
  Filter lane's 80 … 16k marks are evenly spaced per octave. Draw a pitch rise → Render plays it.
  Apply → the file becomes stereo with the envelopes; Undo restores it. **Listen.** **(P)**
- Corpus Concatenative Codec, Build: with nothing open, Mode Build → "Choose a corpus folder."
  and Apply greyed, no Play preview. Choose a folder of WAVs → Apply → "Building corpus…", then
  "● Corpus built" and a Report; no file opens. Try dac, encodec and mock (dac/encodec download
  their model the first time). **(P)**
- Corpus Concatenative Codec, Match: open a file → a preview; Match preset Rhythmic → page 2
  shows 40 / 40 / 20 / 1.5 / 10 / 0.1; edit one → the menu goes back to Custom. **Listen.** **(P)**
- Corpus Concatenative Codec, Draw (nothing needs to be open): the Brightness contour row opens
  the curve editor with 0 s … 4 s marks along the bottom; draw → the preview follows. Draw
  duration s 8 → the curve keeps its shape over 8 s. Previews save no contour file; Apply saves
  one in the saved-contours folder. Play after Apply shows only with Draw a curve. Draw source Contour file → "Choose a contour
  file."; the picker opens in the saved-contours folder; pick one → preview. **Listen.** **(P)**
- Corpus Concatenative Codec, Gesture rhyme and Continuation tail: a preview each; Tail with a
  stereo file → "This mode takes a mono selection." and Apply greyed. **Listen.** **(P)**
- Corpus Concatenative Codec, Polyphonic layers (mono file): Layer output Both → Apply makes the
  stereo mix and "… – voice 1", "… – voice 2"; Separate voices → voice 1 is the result and
  "… – voice 2" beside it. Export aligned WAV stems on → "Choose an export folder, or turn Export
  aligned WAV stems off." until a folder is picked; the stems land there. **Listen.** **(P)**
- Preset menus that now fill rows (were inert): OM Rhythm Tree Slicer, Classic FIR / IIR Filter
  Bank, Entropy Smart De-esser, Frequency Shifter, Hilbert Transform for Drums, MFCC Transformer,
  Wave Terrain Synthesis, Metamodulator, Self-Similarity Spectral Resynthesis, Phase Magnet,
  Reich Generator: pick a factory preset → the rows change to the script's values. **(P)**

## Node window
- The hands-on review of the node window as a whole is still open (PLAN.md).

## Praat scripts offered as Open in Praat (not reviewed yet)
- The 0 scripts in docs/praat-review-queue.md appear in PROCESSES with an "Open in Praat"
  button; each opens in Praat's own window with the selection. **(P)**
- A py/ one (e.g. Envelope Editor) → runs with shinui's Python venv. **Not checked** (the test
  display has no venv). Expect Praat's trust window before the script writes a file or runs a command: answer it
  yourself (decided).
- Kotoński FSM Event Generator is back as Open in Praat (its hoist no longer matches upstream).

## General
- Ctrl+K and the PROCESSES filter ignore accents: "kotonski" finds Kotoński FSM Event Generator.
- Process panel notes that sit after a settings page's last field now end that page.
- Submenus open by click and by the Right key.
