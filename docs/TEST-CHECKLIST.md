# Hands-on test checklist

Features checked only on a virtual display (no sound, no real dialogs), from M1′ A on. Each line: what to do → what should happen. **(P)** marks a decision you made quickly
in the gui_blocking review and planned to refine while testing.

## 1. Files and buffers (K)

### Sidebar and BROWSE
- [ ] Sidebar tabs read OPEN n · BROWSE · PROCESSES.
- [ ] BROWSE shows ↑ parent, the path, Choose… and Filter.
- [ ] BROWSE lists folders and WAV/FLAC/AIFF only (no hidden files).
- [ ] BROWSE rows show rate · depth · channels · length.
- [ ] BROWSE starts at the last folder.
- [ ] Keys in BROWSE: Up/Down, Home/End, PageUp/Down move.
- [ ] Enter / double-click opens a file.
- [ ] Backspace goes to the parent folder.
- [ ] F2 renames.
- [ ] Delete → "Move <name> to the Trash?".
- [ ] Typing filters the list.
- [ ] A toggles audition. Audition on → the selected file plays after resting 300 ms. **Listen for it.**
- [ ] Space stops the audition.
- [ ] Right-click a BROWSE row: Open · Rename · Move to Trash · Show in File Manager.
- [ ] Show in File Manager opens your file manager on the item (not testable on the virtual display).

### OPEN
- [ ] Right-click a file in OPEN: Save · Save As… · Rename · Reload from Disk · Close · Move to Trash.
- [ ] F2 and Delete work in OPEN.
- [ ] Up/Down switch files.
- [ ] Filter appears from 8 open files.
- [ ] Rename an open file → renamed on disk together with its .headstails.
- [ ] Reload from Disk on an edited file asks first, then clears undo.
- [ ] Clicking the waveform takes focus off the lists (Delete then deletes the selection).

## 2. Save (A)
- [ ] Save (Ctrl+S) keeps the file's own format.
- [ ] Save As… (Ctrl+Shift+S): the system dialog first, then the "Save As" panel (Format 16 / 24 / 32-bit float).
- [ ] Dither is greyed at 32-bit float.
- [ ] Save All (Ctrl+Alt+S) asks Save As for never-saved results and FLAC/AIFF sources (same name, .wav).
- [ ] In Save All, Cancel skips one file and leaves it marked.
- [ ] Close with changes: "Save changes to “<file>”?" (Save, Don't save, Cancel). **Real dialogs not driven on the virtual display.**
- [ ] Quit with changes: "<n> files have unsaved changes." (Save all, Don't save, Cancel).

## 3. Export (B)
- [ ] File ▸ Export…: FLAC (Depth 16/24) or MP3 (Bitrate 128–320).
- [ ] A file with more than 2 channels, or an MP3-illegal rate, shows the reason instead of Export.
- [ ] **Open the exports in another player.**
- [ ] Export Regions… (Ctrl+Shift+E) is greyed without markers.
- [ ] Export Regions shows Folder, Subfolder, Base name, Depth, Dither, Limit length, Normalize, Fade in / out.
- [ ] Export Regions summary: "<n> regions → <base>-001.wav …".
- [ ] Export Channels…: rows "Ch n" with Mono / Skip / Pair with next.
- [ ] Existing files → "<n> files already exist in <folder>. Replace them?".
- [ ] When done: status bar "Exported …".

## 4. Large files (J)
- [ ] Set Settings ▸ Memory limit low (or open a file bigger than it) → the file appears at once.
- [ ] While reading: "Reading <file>… n%" with a bar and Cancel; other files stay usable.
- [ ] Cancel → the file closes and the previous one is active.
- [ ] File list says "streamed, read-only"; status bar says "Streamed, read-only".
- [ ] Navigation, zoom, selection and playback (loop included) work.
- [ ] Edit keys (e.g. Ctrl+X) are greyed; the key shows "Cut doesn't work on a streamed file…".
- [ ] Process ▸ Remove Empty Channels removes empty channels.
- [ ] Ctrl+Z / Ctrl+Shift+Z undo and redo that.
- [ ] Save As writes a new file and reopens it (fully editable if it now fits).
- [ ] Save As onto the same file → "Can't save over the file being read. Pick another name."
- [ ] File ▸ Export Channels writes the chosen mono / pair files.

## 5. Navigation, view and playback (G, H)
- [ ] Left/Right move one column, Alt+Left/Right one sample.
- [ ] PageUp/Down move a screen, Up/Down zoom time, Home/End go to the ends.
- [ ] Shift + those keys extend the selection.
- [ ] Shift+Up/Down and Alt+wheel zoom amplitude.
- [ ] View ▸ Fit amplitude to peak (A).
- [ ] View ▸ Time ruler.
- [ ] View ▸ Gradient.
- [ ] Edit ▸ Snap to zero crossings (Z).
- [ ] Play ▸ Loop (L) and the Loop button.
- [ ] Cursor follows playback (I).
- [ ] View follows playback (F).
- [ ] Snap, Loop, Cursor follows and View follows are all remembered after a restart.
- [ ] **Listen**: loop seams.
- [ ] **Listen**: a multichannel file's stereo fold (odd channels left, even right, level by √ of the live channels, limiter).
- [ ] Waveform drawing is smooth and exact at every zoom level.

## 6. Many channels (I)
- [ ] Open a file with many channels → lanes fill the window, at least 96 px each, then scroll.
- [ ] View ▸ Taller / Shorter channels, Ctrl+Shift+Up / Down, Ctrl+Shift+wheel change the lane height (24–2000 px).
- [ ] Lane height is kept per open file.
- [ ] `,` / `.` move one channel, `<` / `>` one page; also in the View menu.
- [ ] Each lane's gutter shows "Ch n" (the original number, also after removing channels).

## 7. Edit (C)
- [ ] Cut / Copy / Paste / Delete work.
- [ ] Copy to New File (Ctrl+Shift+C).
- [ ] New File from Left / Right Channel.
- [ ] Markers move with the audio.
- [ ] Paste between files with a different rate or channel count → "Paste" panel (Resample / Paste as is, a "Ch n ←" row per channel).
- [ ] **Listen to a resampled paste.**

## 8. Markers (E)
- [ ] M inserts "Marker N" (at the mouse when the cursor already has one).
- [ ] Shift+M deletes the nearest marker.
- [ ] [ ] jump between markers; { } extend the selection.
- [ ] Drag a flag or line → the marker moves (snaps with Snap on).
- [ ] Double-click a flag → rename.
- [ ] Right-click a flag ▸ Rename… / Delete.
- [ ] Double-click in the waveform selects between markers.
- [ ] T adds markers at transients.
- [ ] + / − change the threshold ("Transients <n> dB" in the status bar).
- [ ] / and \ jump to rising edges.
- [ ] Markers survive save / reopen (WAV cue chunks).
- [ ] Markers show in another program that reads cue chunks.

## 9. Head and tail marks (F)
- [ ] H adds a mark at the cursor (at the mouse when the cursor already has one).
- [ ] Shift+H deletes the nearest mark.
- [ ] Marks are orange dashed lines, labels H1 / T1… below the marker flags.
- [ ] Drag a mark (line or label) → it moves, snaps with Snap on.
- [ ] Right-click a label ▸ Delete.
- [ ] Markers ▸ Clear Head/Tail Marks, undoable.
- [ ] A DISTMORE process with too few pairs → "Needs 2 head/tail pairs; n found. Add marks with H.", Apply and Play preview greyed.
- [ ] **Check a scramble mode too.**
- [ ] Marks survive save / reopen (.headstails file).

## 10. Built-in processes (D)
- [ ] Reverse (Ctrl+R) and Trim (Ctrl+T) apply at once.
- [ ] Panels open for Normalize (Ctrl+N), Gain (Ctrl+G), Fade In / Out, Technical Fades, Mix to Mono (Ctrl+M), Mix Multichannel to Stereo, Resample, Remove Empty Channels, Remove DC Offset, High-Pass Filter, Auto-trim Silence.
- [ ] Range processes: auto-preview, Play preview, A/B, Apply to Selection / New buffer.
- [ ] **Listen to previews and A/B.**
- [ ] Whole-file processes (Resample, Remove DC, Remove Empty Channels): no preview, "Acts on the whole file."
- [ ] Every result undoes with Ctrl+Z.

## 11. Recorder
- [ ] File ▸ Record… (Ctrl+Shift+R; Reverse keeps Ctrl+R).
- [ ] Arm input (Shift+R); R starts / stops.
- [ ] **Record for real**: meter, monitor, count-in, stop after, takes into a new or open file.
- [ ] Greyed on streamed files and while a curve or formant view is open.
- [ ] **By ear**: Monitor.
- [ ] **By ear**: the count-in tick.
- [ ] **Unplug the input mid-take** → the "input lost" card.
- [ ] Mono Left / Right / Mix from a stereo input (unit-tested only).
- [ ] Kill the app mid-take → the recovery card on the next start; Open works.
- Known follow-ups, not fixed: Undo/Redo don't update the editor's selection; keys are ignored
  while a panel field has focus.

## 12. Pitch curves and formants (L)

### Pitch curves
- [ ] Process ▸ Pitch and Formants ▸ Extract Pitch Curve → "<file> pitch" row under the file.
- [ ] Click the row → curve over the dimmed waveform, table on the right.
- [ ] Drag points (time and Hz).
- [ ] Double-click adds a point; right-click removes one.
- [ ] Drag to the bottom edge = no pitch ("—" in the table).
- [ ] Ctrl+Z / Ctrl+Shift+Z undo / redo the curve.
- [ ] Delete removes the selected point (never the audio).
- [ ] Esc = Done.
- [ ] Audio edit menus are greyed while the curve is open.
- [ ] Transform… → pick one → Preview (dashed) → Apply (one undo step).
- [ ] Loaded curves: Transform greyed with "Transforms need a curve extracted from audio."
- [ ] Save Curve… / Load Pitch Curve… (text breakpoints). **Not checked yet.**
- [ ] Table edits in the curve editor. **Not checked yet.**
- [ ] Closing an edited curve or quitting asks "Save changes to <name>?".

### Formants
- [ ] Extract Formants (Pitch Bands)… → band panel → "<file> formants" row with a heat map.
- [ ] Extract Formants (Frequency Bands)… the same. **Not checked yet.**
- [ ] Freeze Formant Snapshot at Cursor → "<file> @ m:ss.t" with an envelope line (reuses formants covering the cursor; otherwise extracts them first).
- [ ] Formants Put panel: a choice of formant rows; with none: "Extract formants first…".
- [ ] Formants Put Apply. **Not checked (only Preview).**
- [ ] Oneform Put. **Not checked.**
- [ ] Psow Stretch etc.: drop-down "Detected" / a curve from OPEN.
- [ ] Curve and formant rows in OPEN: F2 renames, Delete and right-click work. **Not checked yet.**

### In the node window
- [ ] Pitch and Formants group: Extract Pitch, Extract Formants, Formant Snapshot, the 17 transforms.
- [ ] Green / mauve / dashed-mauve cables.
- [ ] Small graphs on nodes after render.
- [ ] Output → row in OPEN.
- [ ] A transform node. **Not checked.**
- [ ] A curve cable into a setting. **Not checked.**
- [ ] Formants Put rendered. **Not checked.**
- [ ] Formant Snapshot. **Not checked.**
- [ ] Analyse at FFT size 512 → Oneform Put, with a Formant Snapshot in its snapshot inlet → renders (was "INVALID DATA"; the snapshot follows the Analyse settings, 2026-12-17).
- [ ] The same Formant Snapshot also into a second Oneform Put whose Analyse is at 1024 → the snapshot fails with "This node feeds Put nodes analysed at different FFT sizes (512 and 1024). …".
- [ ] Input from OPEN or a curve file. **Not checked.**
- [ ] A file Input that isn't open. **Not checked.**
- [ ] Saving and reopening a patch with these nodes. **Not checked.**

## 13. Praat processes: the panel in general
- [ ] Ctrl+K and the PROCESSES filter ignore accents: "kotonski" finds Kotoński FSM Event Generator.
- [ ] A process with no settings shows no preset bar (e.g. Audiovisual Sonification). **(P)**
- [ ] Any Praat process with a factory preset that sets a choice row: the choice shown matches the preset (it was one option too far before 2026-12-11).
- [ ] A process whose script has a default internal preset opens with that preset's values in the rows: Rhythmic Imprinting → Segmentation_sensitivity 0.7, Minimum 0.045, Maximum 0.7, Matching Acoustic (Pulse Lock).
- [ ] Pick another Factory preset, then "Preset: Default" → those values again.
- [ ] Preset menus that now fill rows (were inert): OM Rhythm Tree Slicer, Classic FIR / IIR Filter Bank, Entropy Smart De-esser, Frequency Shifter, Hilbert Transform for Drums, MFCC Transformer, Wave Terrain Synthesis, Metamodulator, Self-Similarity Spectral Resynthesis, Phase Magnet, Reich Generator: pick a factory preset → the rows change to the script's values. **(P)**
- [ ] Process panel notes that sit after a settings page's last field now end that page.
- [ ] A generator (e.g. Rhythmic Imprinting with Generate only, or VoidMosaic): after Apply opens its file, the panel's rows keep your settings.
- [ ] Click anywhere in a process panel (e.g. its title), then Space → the preview starts or stops; the file does not play.

### Random seed 0 = a new variation (2026-12-15)
- [ ] A process with Random_seed 0 (e.g. Peephole montage): Apply gives the preview you heard.
- [ ] Apply again → a different result (a new variation each Apply).
- [ ] Change a row → the new preview is a new variation; with a fixed seed (e.g. 7) two Applies give the same result.

### Page toggles (90 processes: Advanced_settings, Show parameters, Edit_details …)
- [ ] The toggle is a row, with the script's default (most off).
- [ ] Its page shows only while it is ticked. Basic Mirror: Edit_details on → the Details page, already open.
- [ ] Basic Mirror: Edit_details off → the page is gone, and the result is the script's own defaults.
- [ ] Creative Convolution / Velvet Reverb / FDN / Anti-Similarity / Fractal Hologram / CorpusMosaic: the page shows with Preset Custom.
- [ ] Mastering Maximizer: the page shows with Mode Custom.
- [ ] Artificial Room: the page shows with Room_preset Custom.
- [ ] Spatial Dramaturgy: Mapping shows with Spatial strategy Custom mapping.
- [ ] Bolero: Advanced shows with Playback_preset "Custom - Advanced Settings"; its Offline page shows with Offline_duration not Natural.
- [ ] Stereo_Mixer's gains 5-8 page: needs Preset Custom, more than 4 inputs and the toggle.
- [ ] HierarchicalRecomposition's preset page: needs a preset other than Custom and the toggle.
- [ ] Spectral Inharmonicity's Bell options: need Bell Analysis and the toggle.
- [ ] Kotoński: its engine pages need Advanced_settings too.
- [ ] A "Show…" toggle never draws a picture.
- [ ] Bolero's "Open the repetitions as files" is on its main rows.

### Left out (should not appear in PROCESSES)
- [ ] Universal Audio I/O.
- [ ] Score-related scripts: OM Score Transformer, Pitch Contour Graphic Score, Formant to MusicXML.

## 14. Praat processes, one by one

### praatAudioTools f09e8a8 (2026-12-21): new and changed scripts
Each: a render of b.wav gives sound, with no Praat error.
- [ ] New: RL RuptureAgent (AI & Adaptive), Frozen Canon (CDP), Minus One (Dynamics & Envelope), Concertato (py, Open in Praat).
- [ ] New, Open in Praat: Psychoacoustic Hearing Profiler, Spectral Sample Finder, Sound as Form.
- [ ] Changed: Entropy Modulated Reverb (now Open in Praat), Cellular Ensemble, Recomposer.
- [ ] Gone from the catalog: the 22 scripts upstream deleted (e.g. Spectral Painter v0.2, Whisper Morph, paulstretch). A saved patch that used one shows an error on that node.

### Airwindows 5f121f3 (2026-12-22): new effects
- [ ] BezEQ4 (Filter), Meltdown, PurestConsole4 and TapeDustFix are in the process list; a preview of b.wav gives sound.

### Relational Gesture Diffusion
- [ ] "Choose a corpus folder." and Apply greyed until a folder is picked; it runs with nothing open.
- [ ] Apply → a stereo file with a marker per gesture (G1, G2…), none for the silences. A file open before gets no dashed marks.
- [ ] Create_listening_sequence off → one file per gesture, "Relational_Gestures_seed1_G1", "…_G2"…
- [ ] Export_individual_gestures on with no folder → "Choose an output folder, or turn Export individual gestures off."
- [ ] With an output folder: changing rows exports nothing; Apply writes one new folder in it.
- [ ] **Listen.**

### Interactive Vocal Tract Lab (needs the Qt libraries)
- [ ] Picking it or changing rows opens nothing; the button says Open lab.
- [ ] Open lab with nothing open → the lab's window, "Lab open…", the button says Stop; Stop closes the window, with no error.
- [ ] Return to Praat with several sounds → "● Sounds opened"; each opens as a file under the script's name ("vocal_tract_gesture"…).
- [ ] Initial_source "Selected Sound" → Open lab needs a file; the sounds are named after it; the file itself is unchanged.
- [ ] Closing the lab without Return to Praat → no file, no error.
- [ ] Play with the lab: drag the tongue, record a gesture, send it back.

### Bolero Delay Machine (offline only)
- [ ] A render of b.wav: Apply → new stereo file.
- [ ] Compositional preset "Competing Memories" → Playback_preset Undercurrent, Range_s 37, Interval_s 11.3.
- [ ] Editing Range_s → Manual.
- [ ] Standards on a page resets that page.
- [ ] Structure "Continuous delay" with Independent Delays and Compositional_process Forgetting → the script's warning in the panel, Apply greyed.
- [ ] Back to Standard → Apply is back.
- [ ] Advanced ▸ "Open the repetitions as files" → one file per repetition ("… – repetition 1" …) beside the result.
- [ ] Match Source / Fit to Target → "If the duration conflicts" row; the Report says when it applied.
- [ ] **Listen.** **(P)**

### CHORD DETECTION
- [ ] Preview shows chords dashed on the waveform; Report section. **(P)**
- [ ] "Add chord markers" adds them as markers (undoable). **(P)**

### Chladni Resonance Lab
- [ ] "Open in Praat" opens the lab in Praat's own window with the selection (also with no file open). **(P)**

### Audiovisual Sonification / Ikeda audiovisual
- [ ] Audiovisual Sonification: "Open in Praat" → its setup page in Praat; Run → animation with sound. **Watch and listen.** **(P)**
- [ ] Ikeda audiovisual: settings in the panel; "Open in Praat" runs the study in Praat's window. **Watch and listen.** **(P)**
- [ ] Quit Praat, then Open in Praat again → must still work (this failed before a fix).

### Corpus Concatenative Codec
- [ ] Build, nothing open: Mode Build → "Choose a corpus folder." and Apply greyed, no Play preview. **(P)**
- [ ] Build: choose a folder of WAVs → Apply → "Building corpus…", then "● Corpus built" and a Report; no file opens.
- [ ] Build: try dac, encodec and mock (dac/encodec download their model the first time).
- [ ] Match: open a file → a preview. **(P)**
- [ ] Match: preset Rhythmic → page 2 shows 40 / 40 / 20 / 1.5 / 10 / 0.1; edit one → the menu goes back to Custom.
- [ ] Match: **Listen.**
- [ ] Draw (nothing needs to be open): the Brightness contour row opens the curve editor with 0 s … 4 s marks along the bottom. **(P)**
- [ ] Draw: draw → the preview follows.
- [ ] Draw: Draw duration s 8 → the curve keeps its shape over 8 s.
- [ ] Draw: previews save no contour file; Apply saves one in the saved-contours folder.
- [ ] Draw: Play after Apply shows only with Draw a curve.
- [ ] Draw source Contour file → "Choose a contour file."; the picker opens in the saved-contours folder; pick one → preview.
- [ ] The Contour file picker lists .txt files ("All files" as the second choice).
- [ ] Draw: **Listen.**
- [ ] Gesture rhyme and Continuation tail: a preview each. **Listen.** **(P)**
- [ ] Tail with a stereo file → "This mode takes a mono selection." and Apply greyed.
- [ ] Polyphonic layers (mono file), Layer output Both → Apply makes the stereo mix and "… – voice 1", "… – voice 2". **(P)**
- [ ] Polyphonic layers, Separate voices → voice 1 is the result and "… – voice 2" beside it.
- [ ] Export aligned WAV stems on → "Choose an export folder, or turn Export aligned WAV stems off." until a folder is picked; the stems land there.
- [ ] Polyphonic layers: **Listen.**

### CorpusMosaic (needs the venv with librosa)
- [ ] With no corpus folder: "Choose a corpus folder." and Apply greyed. **(P)**
- [ ] Choose a folder of WAVs → Apply makes "b – CorpusMosaic".
- [ ] Preset menu ▸ Factory ▸ Granular Scatter → the "Preset parameters" page shows 35 / 75 / 0.15 … −38.
- [ ] Stereo_comparison on → a second file "b – CorpusMosaic – comparison" (stereo).
- [ ] **Listen.**

### Envelope Editor
- [ ] Open a mono file → four rows (Pan, Pitch (st), Intensity (dB), Filter (Hz)), a preview. **(P)**
- [ ] A row opens the editor: four lanes over the waveform with the script's labels.
- [ ] The Filter lane's 80 … 16k marks are evenly spaced per octave.
- [ ] Draw a pitch rise → Render plays it.
- [ ] Apply → the file becomes stereo with the envelopes; Undo restores it.
- [ ] **Listen.**

### FluidEventFields
- [ ] A named preset → preview and a Report ("Events detected …"); no pages. **(P)**
- [ ] Preset Custom → the four pages "Custom 1 of 4: Analysis" … "Custom 4 of 4: Output".
- [ ] Changing Field type changes the preview.
- [ ] Draw_visualization on → a picture under the preview.
- [ ] **Listen.**

### Gestural Correspondence
- [ ] "Add folder…" under Corpus_A_folders and Corpus_B_folders; × removes a folder.
- [ ] With either empty: "Add a folder for Corpus A./B." greys Preview/Apply.
- [ ] Apply → a new stereo file.
- [ ] The Advanced settings page is always there.

### Gestural Interplay
- [ ] Voice folders list (2–4, A first); "Add at least 2 voice folders." until there are two. **(P)**
- [ ] Pages "Matching and timing" and "Mix and output".
- [ ] Export_files on without an Output folder → "Choose an export folder, or turn Export_files off." and Apply greyed, also with Edit_mix_output_and_cache off.
- [ ] Create_voice_Sounds → Apply opens "Gestural Interplay" and "Gestural Interplay – voice A", "– voice B"… and ends on the mix.
- [ ] **Not checked by hand (folder dialog); listen.**

### GranularNavigationEngine (nothing needs to be open; needs the venv with PyTorch)
- [ ] "Choose a folder of audio files." and Apply greyed until a folder is picked. **(P)**
- [ ] Then a preview, a Report, and Apply opens a new stereo file.
- [ ] Spatial_preset Slow Panorama → Width 1, Inertia 0.85; editing one → Custom.
- [ ] Draw_visualization → a picture.
- [ ] **Listen.**

### Kotoński FSM Event Generator
- [ ] Runs with nothing open (Synthetic material). **(P)**
- [ ] One settings page at a time: Etude planner (Etude), Microstructures montage, AELA planner (Aela), Legacy FSM engine (Sparse / Dense / Custom, or profile Legacy).
- [ ] Creative extension adds rows on AELA/Etude.
- [ ] Preset ▸ Factory ▸ Sparse fills the Legacy page; editing a row there switches to Custom.
- [ ] Sound_source "Selected Sound object" uses the selection; with nothing open: "Open a file to use as source."
- [ ] Apply with "Selected Sound object" makes a file (until 2026-12-12 the app refused it: "needs 0 input(s); 1 given"). **(P)**
- [ ] Research_report Full → Report section.
- [ ] **Listen.**

### LatentSTFTDecoder (needs the venv)
- [ ] No Details page at first. Edit details on → "Details - Latent STFT Decoder". **(P)**
- [ ] Processing Fast → Latent_size 6, Epochs 15, Vae_freq 16, Vae_frames 8.
- [ ] STFT Spectral → N_fft 1024, Hop_length 256, Patch_frames 64.
- [ ] Editing Latent_size → Processing Custom, and the page stays with Edit details off.
- [ ] Deep with STFT not Custom → the page and its headings are gone.
- [ ] A preview and a Report ("=== COMPLETE ===").
- [ ] Draw_visualization on → a picture.
- [ ] **Listen.**

### MatterGestureBridge
- [ ] "Matter sound file" at the top; "Choose a Matter sound file." and Apply greyed until a file is picked. **(P)**
- [ ] The picker lists wav/flac/aif/aiff/ogg ("All files" as the second choice).
- [ ] Preset menu ▸ Factory ▸ Crystalline trace → Griffin_Lim 80, Freeze 0.1, Gesture 0.8 …
- [ ] Editing a row → "Preset: Default".
- [ ] More_options on → "Analysis ranges" page.
- [ ] With a long Matter file: a preview and a Report ("=== Matter Gesture Bridge complete ===").
- [ ] Reuse cache on → the second run on the same Matter is faster.
- [ ] Draw_visualization on → a picture.
- [ ] **Listen.**

### Peephole Montage
- [ ] With no markers in the selection (or file) → "Needs at least one marker. Add markers with M.", Preview/Apply greyed. **(P)**
- [ ] Add markers → preview; each marker becomes a window (Window_length), joined in order → new file.
- [ ] Montage_style shows its own rows (Unreliable narrator: UN_*; Microscope: Microscope_*).
- [ ] Asymmetric_windows shows Pre/Post_length.
- [ ] Output_gain_handling "Peak to target" shows Peak_target.
- [ ] Random_seed 0 = new each run.
- [ ] Moving a marker re-renders the preview.
- [ ] **Listen.**

### Pitch Loop Finder
- [ ] Preview shows "Loop N" / "Repeat N" dashed. **(P)** **Not driven in the app yet.**
- [ ] "Add loop markers" adds them.

### PlayMultichannel
- [ ] Open a file with more than two channels → "Sound: <name>   (N ch, rate Hz, duration s)" above the rows. **(P)**
- [ ] Device lists the cards ("System default" first).
- [ ] Apply → the selection plays on the chosen card with all its channels ("Playing…"); Apply reads Stop.
- [ ] Stop ends playback at once.
- [ ] Afterwards "● Played" and a Report.
- [ ] Close and reopen the panel: the device is kept.
- [ ] Quit and restart the app: the device is still chosen.
- [ ] A selection longer than 2 minutes plays to the end with no question.
- [ ] Changing a row while it plays stops it.
- [ ] **Listen.**

### Rhythmic Imprinting
- [ ] Nothing open, Rhythmic_source Generate, Imprint off → only Rhythmic_model, the two toggles and Random_seed, and a page "Generate: Motivic Development". **(P)**
- [ ] Changing the model changes the page title.
- [ ] Standards resets the page's seven rows.
- [ ] Apply → a new file with the rhythm, a picture and a Report.
- [ ] Imprint on, with a file open → the matching rows and Keep_generated_rhythm_as_Sound show.
- [ ] Apply → the result and "RI_Rhythm_…" as a second file (none with Keep off).
- [ ] Rhythmic_source Existing Sound A → Driver_A_is ("The selection" / "The second input") and a Second input picker.
- [ ] Pick a second file → the Report's A and B lines name the two files; swapping Driver_A_is swaps them.
- [ ] Imprint off there → the note "Rhythmic_source is 'Existing Sound A' and …" and Apply greyed.
- [ ] Matching_method Compare all three (Preset Manual) → three files "<B>_by_<A>_RI_hybrid…", "…acoustic…", "…cnn…".
- [ ] A second run on the same files is faster (engine cache).
- [ ] **Listen.**

### Scala Scale Auralizer (no file needed)
- [ ] Scale drop-down lists 12/19/22/31-EDO, Just 5-limit (12), Pythagorean (12), Just 7-limit (7), Partch 43, then your loaded files, then "Load .scl…" / "Remove from list". Bundled ratios are **(P)**.
- [ ] **Load a .scl of yours**; it stays in the list after a restart.
- [ ] "Remove from list" takes it out.
- [ ] A loaded file you delete drops off the list.
- [ ] Mode ▸ A/B compare shows "Compare with".
- [ ] **Listen**: do the scales sound right (A, then B)?
- [ ] Apply → new file.

### SelfReflectiveFeedback
- [ ] Rows Stage, Max_iter (1–20), Default_iter (1–20), heading "After Default_iter iterations" with Next_action (Continue automatically / Stop — keep current result), Tolerance (0.005–0.20), Debug. **(P)**
- [ ] Stop → the Report ends "Iterations: <Default_iter>", "Stop reason: user_stop".
- [ ] Continue → more iterations.
- [ ] Apply opens a new file.
- [ ] Stage 4-Channel Canon gives four channels.
- [ ] Debug on → the Python command lines in the Report.
- [ ] **Listen.**

### Sonic Syntax
- [ ] Preview shows "Phrase N" dashed. **(P)**
- [ ] "Add phrase markers" adds them.
- [ ] Tick Extract_segments_as_sounds → the button reads "Add markers and open phrases".
- [ ] That button adds the markers and opens <file>_phrase1, _phrase2… behind the source file, which stays active.
- [ ] **Try Fully Adaptive mode on real speech/music** (on a synthetic signal it found no pauses; Manual worked).

### Spatial Dramaturgy Composer
- [ ] "Dramaturgy and behaviour" and "Mapping" sections. **(P)**
- [ ] Mapping rows change with Spatial strategy and (on Auto, Archetype mode) with Archetype.
- [ ] Editing a row sets Spatial strategy to Custom mapping.
- [ ] Draw mode (shown as "Draw (a curve over the waveform)") → "Dramaturgy curve" row, drawn over the waveform (0 calm … 1 maximal), starts as an arch.
- [ ] Output Stereo / Quad / 8-ring / custom ring / ambiX → new file with that many channels.
- [ ] **Listen** to the stereo result and the motion.

### Spatial Trajectory Painter
- [ ] Speaker array: Trajectory editor with "Position (channel)", channel marks, a map of speakers on a line.
- [ ] Ring: the map is a circle and wraps past N.
- [ ] Ambisonic: Azimuth (Front/Left/Right/Back), the shorter way round across ±180, optional Elevation, map on a circle.
- [ ] The fields switch with the representation.
- [ ] Preview plays the stereo monitor. **Listen: does the motion read correctly?**
- [ ] Apply → multichannel file (8 ch line, or 4/9/16/25/36 ch ambiX).

### Spectral Inharmonicity Analyzer
- [ ] String / General / Bell Analysis → Preview gives the Report (and the picture with Draw_report). **(P)**
- [ ] Analysis modes: no Apply, no Play preview / A/B (Space does nothing).
- [ ] Bell Analysis shows "Bell analysis options".
- [ ] Bell Synthesis / Resynthesis shows "Bell synthesis" with Standards (resets the page) and Apply → new file.
- [ ] Export_files writes into Output_directory (empty = your home folder).
- [ ] **Listen** to the bells.
- [ ] Check the report numbers on a real piano/bell note.

### Stochastic Composer (native panel)
- [ ] Choose… a folder of WAV/FLAC/AIFF → "n recordings · m skipped", a candidate. **(P)**
- [ ] ▶ Candidate / Local / Global / Composition play; ■ Stop stops.
- [ ] Auto-audition plays each new candidate.
- [ ] Accept adds it to the list (a new candidate follows); Reject draws another; Undo last removes the last.
- [ ] Transition_gap_ms / Edge_fade_ms change what you hear.
- [ ] Against the selection mixes the selected sound in auditions only.
- [ ] Finish → "Stochastic_Composition_New_Voice" with the accepted recordings.
- [ ] New session clears.
- [ ] Closing and reopening the panel keeps the session.
- [ ] **Not checked by hand at all (folder dialog); listen.**

### UPIC Draw Synthesis
- [ ] Arcs editor: Play arc renders and plays only the current arc. **Listen.**
- [ ] **Listen** to the full preview.
- [ ] Keep individual arcs + Apply → "UPIC Draw Synthesis" plus one "– arc N" file per arc.
- [ ] The main result is the active file afterwards.

### VoidMosaic (nothing needs to be open; needs the venv with librosa)
- [ ] "Choose a corpus folder." and Apply greyed until a folder is picked. **(P)**
- [ ] The rows open with Standard Mosaic's values (Target 10 s, Grain 250 ms …).
- [ ] Preset menu ▸ Factory ▸ Deep Drone Mutation → 30 s, 800 ms, 75 % ….
- [ ] With a folder of audio files: a preview, a Report ("=== COMPLETE ==="), Apply opens a new stereo file.
- [ ] Draw_visualization → the void map picture.
- [ ] **Listen.**

### Wave Gesture Path Performer (nothing needs to be open; needs a Genki Wave ring or another BLE-MIDI controller sending CC 1/2/3)
- [ ] "Choose a corpus folder." and Record take greyed until a folder is picked. **(P)**
- [ ] No preview runs while you change rows.
- [ ] Record take → "Recording take…" with "Take 1: starting in 3...", then "Take 1: RECORDING (8.0s)", "Take 1: recording finished."
- [ ] The button reads Stop meanwhile, and Stop ends the take.
- [ ] Then "● Take recorded", a figure and a Report.
- [ ] The take opens as a new file "Wave Gesture Path Performer"; with Auto_play on it plays.
- [ ] The rows (the folder too) stay as they were.
- [ ] Record take again → another file.
- [ ] The note "Tilt = sound path | Pan gesture = timbral-path scrub | Roll = volume" under the rows.
- [ ] **Listen.**

### Universal Convolution Generator (bump 2026-12-15)
- [ ] Each algorithm's Preset lists Manual and only that algorithm's presets (Accelerando: Drum roll, Long rush).
- [ ] Pick a preset → Duration and the algorithm's rows take its values; editing one switches the Preset to Manual.
- [ ] The algorithm's own rows change the result (e.g. Accelerando's Number_of_pulses).
- [ ] **Listen.**

### Artificial Room (bump 2026-12-15)
- [ ] New rows: Late_reverb_gain_dB, Decay_time_scale, Spatial_mode; on the Advanced page Random_seed and Output_level_mode.
- [ ] Stereo_width_percent shows only with Spatial_mode Stereo Room or Independent Spaces.
- [ ] **Listen.**

### LatentPbind (bump 2026-12-15)
- [ ] Advanced page: End_of_source, Donor_min_residence_ms, Max_spectral_gain_dB, Spectral_detail, Voice_mix; Decoder_detail is gone.
- [ ] **Listen.**

### Generative Temporal Polyphony (new 2026-12-15)
- [ ] Detailed_settings → three pages: "Analysis, anchors and time", "Generation and polyphony", "Coupling dimensions and grains". Preset Custom shows them too.
- [ ] A preset fills the page rows; editing one switches the Preset to Custom.
- [ ] Output_channels 2 / 4 / 8 → a new file with that many channels.
- [ ] **Listen.**

### Cellular Ensemble (new 2026-12-15)
- [ ] A Synthesis preset with nothing open → Apply opens a new file.
- [ ] An Audio or Adaptive preset, or Operating_mode Audio Corpus or Adaptive Ensemble, with nothing open → "Open a file to use as source." and Apply greyed.
- [ ] Edit_detailed_parameters → four pages: "Musical material", "Ensemble behaviour", "Audio corpus and space", "Form and output". Preset Custom shows them too; a preset fills them.
- [ ] Export_performer_stems → a "Stems folder" row; empty: "Choose a folder for the stems, or turn Export_performer_stems off." and Apply greyed; with a folder the stems land in it.
- [ ] **Listen.**
- [ ] Preview Cellular Ensemble and stop it; Apply it once to the end → no new `AudioTools_*` or `temp_*` entries in your home folder (2026-12-17).

## 15. Node window
- [ ] The hands-on review of the node window as a whole is still open (PLAN.md).

### Seeds, envelope rows and errors (2026-12-15)
- [ ] A node with Random_seed 0 keeps its result while you listen and edit elsewhere; each Render gives a new variation.
- [ ] Envelope rows (e.g. "Rotation XY -10 → 10"): the curve is pale and behind the name and values; the outline is pale too.
- [ ] A render error shows in a red box at the top of the right sidebar; the canvas doesn't move. × closes it; a new render clears it.
- [ ] Open the node window with nothing open, then open a file in the editor → the window's "Active:" line names it and Render works.
- [ ] Close the node window (Ctrl+W) and open it again (Ctrl+Shift+N) → it opens.

### Right-click menus, ports and utility chips (2026-12-15)
- [ ] Right-click a process node → Edit all…, Help (F1), Bypass (B), Listen here, Duplicate (Ctrl+D), Disconnect all, Delete node (Del, in red).
- [ ] Right-click an Input / Output / Envelope node → only the items that apply (no Edit all, Help, Bypass; no Listen here on an Envelope).
- [ ] Right-click a node outside the selection → it becomes the selection; inside a selection → Bypass, Duplicate and Delete node act on the whole selection.
- [ ] Bypass and Listen here show a tick when on.
- [ ] Help → a panel beside the node: the process's description, then each setting with its own description; drag its title bar; × or Esc closes it.
- [ ] F1 with one process node selected opens Help.
- [ ] Duplicate → copies 40 px down-right, with the cables among them and their own curves; a setting driven by an Envelope node that wasn't copied goes back to its value. One Ctrl+Z undoes it.
- [ ] Disconnect all → every cable to and from the node goes; settings its envelopes drove keep their values. Greyed with no cables.
- [ ] Right-click a setting's envelope inlet → Create envelope, Draw its own curve, Disconnect.
- [ ] Create envelope → an Envelope node left of the node, cabled into the setting, flat at the setting's value (the render doesn't change). A second one on the same node goes below the first. One Ctrl+Z undoes it.
- [ ] Draw its own curve → the larger curve editor for the setting's own curve.
- [ ] The larger curve editor after dragging a point: its title bar still moves it, × and Esc close it (it used to stay open, 2026-12-22).
- [ ] Disconnect → the cable or own curve goes, the setting keeps its value; greyed when nothing drives it.
- [ ] Bayesian Drone Weaver, OT Corpus Concatenator, Timbral Similarity Browser, Sound atom composer, Spectral Gesture Forge, Spectral Noise Shaping, Semantic timbre retrieval, Acoustic Pedagogy: no audio inlet; in the editor they run with no file open (2026-12-17).
- [ ] A saved patch with a cable into one of those → opens without that cable, no message; its source stays.
- [ ] Bayesian Drone Weaver with Folder empty, rendered → the error box says "Choose a folder for Folder." (Praat used to crash: "exited with no exit code (killed?)", 2026-12-17).
- [ ] Dynamic Distortion with a Picture node, rendered → the Picture node shows the figure, not the node's name (pictures were broken in every view, 2026-12-17).
- [ ] Right-click a picture outlet → Add picture node: a Picture node right of the node, cabled to the outlet (a second one if it already feeds one). One Ctrl+Z undoes it.
- [ ] Right-click Output's inlet → Add mixer: a Mixer left of Output; what fed Output goes into the Mixer's first inlet, and the Mixer feeds Output. One Ctrl+Z undoes it.
- [ ] Cable two sources into a Mixer (it grows a third inlet) → every Branch gain still drags and shows its new value.
- [ ] Ports and envelope inlets are 16 px dots and catch the mouse a few pixels around them; cables still meet the dots' centres.
- [ ] The toolbar shows Input · Output · Analyse · Resynthesise · Envelope · Picture · Mixer · Crossfade after Save, coloured by what they put out; tooltip "Drag onto the canvas, or click to add".
- [ ] Click a chip → the node appears in the middle of the view; drag a chip → it lands where you drop it.
- [ ] The sidebar still has its Utility group.
- [ ] On a narrow window the toolbar wraps onto a second line (Cache and Clear cache stay reachable).

### Drop a palette node on a port (2026-12-16)
- [ ] Drag a node from the toolbar or the sidebar onto an outlet it fits → it lands right of the node, cabled from the outlet; the outlet's cables now run through it (with Analyse or Resynthesise where needed; a cable it can't feed stays as it was).
- [ ] Drag a node onto an inlet it fits → it lands left of the node and feeds the inlet; what fed the inlet goes into the new node. One Ctrl+Z undoes it.
- [ ] Drop Input on Output's inlet → Input feeds Output; the old source stays on the canvas, unconnected.
- [ ] Drop Analyse on Output's inlet → Analyse → Resynthesise → Output, added without asking.
- [ ] Drop the Picture chip on a picture outlet → a cabled Picture node; the Envelope chip on a setting's envelope inlet → an Envelope node cabled into the setting.
- [ ] While dragging, a port the node fits lights up (white ring); a port it doesn't fit stays as is.

### Drag a canvas node onto a port (2026-12-21)
- [ ] Drag an unconnected node from the canvas onto a cabled inlet → it moves left of that node and goes in between. One Ctrl+Z puts it back, unconnected, where it was.
- [ ] Select two cabled nodes and drag them onto a cabled outlet → the pair goes in between: the outlet feeds the first, the second feeds what the outlet fed.
- [ ] While dragging, a dot the node (or chain) can patch into lights up. A node with cables to the rest of the patch only moves.

### Cable routing (2026-12-23)
- [ ] A cable runs around a node standing between its ends, never behind it. View ▸ Orthogonal cables off (at first): a free curve the shortest way, straight from port to port when nothing is in the way.
- [ ] Orthogonal cables off: no cable makes a sharp corner, a hook at a port or an extra bend, and two cables either cross at a clear angle or stay apart.
- [ ] Orthogonal cables off: while a node is dragged, only its own cables and those it gets in the way of move; the others settle on release.
- [ ] View ▸ Orthogonal cables on (remembered): right angles with small rounded bends, still around the nodes.
- [ ] Orthogonal cables on: cables next to each other run 8 px apart, closer in narrow gaps. Cables from different outlets never share a line.
- [ ] Orthogonal cables on: cables going up along a node to its upper envelope inlets pass clear of the circles of the lower ones.
- [ ] A cable being dragged from an outlet is routed the same way, to the pointer.
- [ ] Drag a node around in a patch with many cables: the cables follow without lag, in both modes.

### Zoom in the node window (2026-12-23)
- [ ] Zooming out keeps proportions. The nodes, their text and the cables shrink together; no label wraps that didn't at 100 %.

### New nodes find free space (2026-12-23)
- [ ] Add mixer on Output's inlet with nodes in the way: the Mixer goes to the nearest free spot, 40 px from its neighbours; no other node moves.
- [ ] Add picture node and Create envelope with nodes in the way: the same.
- [ ] Drop a process on a port with nodes in the way, also when Analyse / Resynthesise comes with it: the same. A process dropped on empty canvas stays where it was dropped.
- [ ] Click a toolbar chip twice: the second node goes beside the first.
- [ ] If the free spot is outside the view, the canvas moves just far enough to show the new node; the zoom stays.

### Status line (2026-12-21)
- [ ] The node count, need render and render messages sit in the status line at the bottom of the node window; the toolbar keeps its height when a render finishes.

### Output length (2026-12-21)
- [ ] Output ▸ Length: "Same as source" (as before), "Source +" with seconds (the chain runs on the source plus that much silence, so tails fit), "Exactly" with seconds (padded or cut to that length). 0–600 s; works for New buffer, Replace selection and File; saved in the patch.

### Delete and patch through (2026-12-20)
- [ ] Shift+Del on a node between two others → it goes; what fed it now feeds what it fed. One Ctrl+Z brings it back.
- [ ] Right-click a node → Delete and patch through (also in the Edit menu). Deleting Analyse between Input and Resynthesise puts an Analyse back in between, silently.
- [ ] Several selected nodes in a chain → the chain closes up; a Mixer downstream takes every source, in new inlets.

### Arrange (2026-12-20)
- [ ] Right-click the empty canvas → Flow left to right, Flow top to bottom, Tidy in place; the Arrange button after the chips and Edit ▸ Arrange offer the same. Columns (or rows) by signal depth, 60 px apart; one Ctrl+Z undoes it.
- [ ] Tidy in place: nodes snap to a 20 px grid, nearly-aligned ones line up, overlaps are pushed apart.
- [ ] With two or more nodes selected only those move; Envelopes sit left of the node they drive, Pictures right of their source.

## 16. General
- [ ] Submenus open by click and by the Right key.

### Number bars (2026-12-21)
- [ ] A setting without a range (Percussive Audio Groove Creator's Tempo_BPM, default 120) → a drag moves about 1.2 per pixel, in whole numbers; with Shift 10× finer, one more decimal.
- [ ] A small one (Min_silence_s, default 0.05) → about 0.0005 per pixel. A whole-number setting moves one per 10 px at most slowly.
- [ ] A bar with a range (CDP, Airwindows) → the full range across the bar's width, as before.
- [ ] Drag on past the screen's edge → the value keeps changing; the pointer is hidden while dragging and comes back where the drag began. Click, double-click to type and Ctrl+click to reset still work.

### Themes (2026-12-21)
- [ ] View ▸ Theme, in the editor and in the node window, lists shinui, the 19 presets, then the theme files with "(file)"; the kept one has a check mark.
- [ ] Hover a theme → both windows show it; Esc → back to the kept theme.
- [ ] Click a theme → both windows keep it; config.toml has `theme = "NAME"`, and it's there after a restart.
- [ ] Copy docs/themes/everforest-dark.toml to ~/.config/shinui/themes/ → "everforest-dark (file)" is in the menu without a restart. Change a colour in the file while it's in use → both windows change.
- [ ] A broken theme file (a bad colour, a missing key) → the editor's status line names the file and the error; fixing the file clears it.
- [ ] `pkill -USR2 -x shinui` reads the theme files again.
- [ ] The heatmap waveform (View ▸ Gradient) keeps its green, yellow and red in every theme.
- [ ] A light theme (catppuccin-latte) → text, menus, cables and the waveform are readable.

### Updates (2026-12-21)
- [ ] Help ▸ Check for updates → the status line says "shinui X is the latest version", "shinui X is out · Update", or "Could not check for updates: <reason>".
- [ ] A newer version → "shinui X is out · Update" in the editor's status line at start, without a file open. Update opens a terminal that runs the installer (a release build) or `git pull --ff-only && ./install.sh` (a source build), then "Quit shinui and open it again to use the new version." and "Press Enter to close this window."
- [ ] Settings ▸ Updates ▸ "Check for updates at start", on by default. Off → no check and no note at start; Help ▸ Check for updates still works.
- [ ] The check at start asks GitHub at most once a day; without a network it says nothing.

### Window size (2026-12-21)
- [ ] First start (no saved window state) → the editor opens maximized; Nodes opens maximized.
- [ ] Make a window smaller, move it, quit → next start it opens at that size and place. Quit while maximized → it opens maximized.

### Shortcuts panel (2026-12-15)
- [ ] On first start the panel shows above the status bar: one line of keys in short words.
- [ ] Click the waveform → "Space play · ←→ move · ↑↓ zoom · Shift+←→ select · M marker · [ ] jump · H head/tail · T transients · Z snap · L loop · Ctrl+X/C/V cut/copy/paste · Ctrl+Z undo · Ctrl+K processes".
- [ ] Click in BROWSE → "↑↓ move · Enter open · Backspace up · A audition · F2 rename · Del trash · type to filter".
- [ ] Click in OPEN → "↑↓ switch · F2 rename · Del trash · Ctrl+S save · Ctrl+W close".
- [ ] Open a pitch curve → "drag move · double-click add · right-click remove · Del delete point · Ctrl+Z undo · Esc done".
- [ ] Click in a process panel → "Space preview · Esc close · Ctrl+K processes".
- [ ] Reassign a key in Settings ▸ Keys (e.g. Play / stop) → the line shows the new key.
- [ ] "All shortcuts" → the full list (by menu, Other keys, Mouse, In panels) under "Keyboard shortcuts"; "Less" → back to one line.
- [ ] In the full list the keys are yellow and the words grey, as in the one-line view.
- [ ] Ctrl+/ and View ▸ Shortcuts panel hide and show it; × hides it.
- [ ] Help ▸ Keyboard shortcuts opens it expanded.
- [ ] On/off and expanded survive a restart.

- [ ] Help in the process panel (2026-12-28): the ? button by the title opens a panel left of the process panel with the description and each setting that has an explanation; ?, × and Esc close it; it can be dragged by its title.
- [ ] F1 opens and closes Help in the process panel, also while a setting's field is being edited; a Praat process shows only its description.
- [ ] Help in the curve editor (2026-12-28): the ? button and F1 on a transform's settings; Esc closes Help first, not the editor.

- [ ] PROCESSES by category (2026-12-28): "By category" / "By engine" above the list; 17 folding headings with counts, each row with its engine at the right; the choice is kept after a restart.
- [ ] Engine names are coloured (2026-12-28), as the nodes are: CDP blue, Praat mauve, Airwindows teal, Built-in pink; in both process lists and searches, Ctrl+K, the process panel's top line and the By engine headings; they follow the theme.
- [ ] Stars in PROCESSES (2026-12-28): pointing at a row shows a star; a starred process is listed under Favourites at the top, also in the node window; the star takes it out again.
- [ ] The node window's list by category (2026-12-28): the same switch and headings; Pitch and Formants and Utility keep their own nodes, and Utility lists its processes after them; a process can be dragged from a heading to the canvas.

- [ ] Renamed processes (2026-12-28): a patch or patch preset saved with "Whisper Morph (2)" opens with Whisper Morph and its values, without "This process isn't in the catalog"; so does the patch the node window remembers from before the update.
- [ ] File ▸ Open Recent (2026-12-28): the last 10 files opened or saved with Save As, name and dim folder, full path on hover; kept after a restart; a missing file is hidden until it is back; Clear Recent empties it, and the item is greyed out when empty.

## 17. Install (2026-12-20)
- [ ] `./install.sh` on a fresh Linux checkout: asks before each install, builds gently, links `~/.local/bin/shinui` and adds the menu entry; shinui starts from the menu.
- [ ] `./install.sh` again → "already up to date", no build.
- [ ] CDP missing → the three choices; "build CDP8 from source" fills `~/cdp` and the CDP processes run.
- [ ] CDP with the fixes (2026-12-28; needs CDP built after that date): Glisten with Pitch Shift 6 and 12 give different sounds; Cascade Echoes with a rising curve on Echoes changes along the sound; Psow Space Grains with separation 1 and -1 differ; Hilite Arpeggiate (On) gives the same sound twice; Waveset Thin (Drop Weakest) is not longer than its input.
- [ ] New CDP process with a pattern (2026-12-28): Waveset Shuffle has a pattern field with preset buttons; abcd-xyz shows "Write the pattern as letters, a dash, letters, for example abcd-dcba."
- [ ] New CDP process in the node window (2026-12-28): Waveset Shuffle's preset buttons and pattern field are on the node.
- [ ] New CDP process with 8 speakers (2026-12-28): Granulate in a Circle gives a stereo result.
- [ ] New CDP process with a table (2026-12-28): Filter Bank (Your Notes) shows its notes as a table; rows can be added.
- [ ] With an older CDP folder set, Iterate Through Filters shows "This process needs a newer CDP. Update shinui to get it."
- [ ] Python: the base set (with python-rtmidi), then the analysis, Qt (Generative Exploration Map) and machine-learning tiers asked separately (`--yes` never answers the 2.5 GB one). A Python without tkinter gets a warning naming the 6 window scripts.
- [ ] On a Mac: shinui.app in ~/Applications opens; Praat processes run. praat_bin is set to Praat's full path even when Terminal already finds `praat` (Homebrew), unless praat_bin was set before.
- [ ] On a Mac with praat_bin empty and Praat from Homebrew or in /Applications or ~/Applications → shinui opened from Finder still runs Praat processes.
- [ ] Themes step: ~/.config/shinui/themes exists with everforest-dark.toml (an existing file is left alone). With Noctalia installed, it asks to set up the template: templates/shinui.toml and `[theme.templates.user.shinui]` in Noctalia's config.toml (backup config.toml.bak-shinui); a second run says it is already set up.
- [ ] `./install.sh --uninstall` removes the link (or the .app) and the menu entry; settings, Python and CDP stay.

### Releases (2026-12-21)
- [ ] Push a tag `v0.1.0` → the Release workflow builds Linux x86_64 (tar.gz + AppImage), macOS arm64 and x86_64 (tar.gz + dmg), and the CDP8 source; a draft release holds them with install-shinui.sh.
- [ ] Actions ▸ Release ▸ Run workflow (version 0.0.0-test) → the same builds as artifacts, no release.
- [ ] `curl -fsSL …/releases/latest/download/install-shinui.sh | bash` → finds the archive for this computer; on Linux asks program or AppImage; runs the archive's install.sh.
- [ ] Unpack an archive, `./install.sh` → app, CDP and praatAudioTools (at the pinned commit) in ~/.local/share/shinui, `cdp_dir` set, link + menu entry (Linux) or ~/Applications/shinui.app (macOS); then Praat, Python, themes. A second run says the scripts are in place.
- [ ] With a working CDP folder of your own in the settings → it asks: this release's CDP or yours.
- [ ] shinui from a release finds the praatAudioTools scripts and the Vector Chain presets in ~/.local/share/shinui without settings.
- [ ] `./install.sh --uninstall` from the archive → removes the app, menu entry, CDP, scripts and presets; keeps settings, themes and Python.
