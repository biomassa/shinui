# Left out in the gui_blocking review

What the Praat gui_blocking review (started 2026-12-10) decided to leave out, whole scripts and
parts of scripts. The full generated list of every excluded script, for every reason, is
`docs/praat-excluded-scripts.md`.

## Whole scripts

| Script | Why | For now? |
|---|---|---|
| `Analysis/OM_Score_Transformer.praat` | score-related | yes, may come back |
| `Analysis/Pitch_Contour_Graphic_Score.praat` | score-related (was built: page viewer, Export all…) | yes, may come back |
| `Analysis/Formant_to_MusicXML_Chord_Converter.praat` | score-related (was built: Save MusicXML…) | yes, may come back |
| `Analysis/Pitch Loop Finder.praat` | older v0.3 copy of `Pitch_Loop_Finder.praat`, which is in | no |
| `py/TinySOL_Retrieval.praat` | needs the TinySOL descriptor database (.db files); after the 2026-12-11 bump it failed without one | no, excluded entirely |
| `Analysis/Recursive WAV opener.praat` | a file loader; shinui's Open and BROWSE cover it | no |
| `Analysis/Universal_Audio_IO.praat` | file utility; shinui's Open, Save As and Export cover it (batch folder conversion could come later as a shinui feature) | no |

The two score scripts that were built keep their code, hoists and (ignored) tests for when they
come back.

## Waiting for Python libraries

Python libraries are installed into shinui's venv only after telling the user; each one
installed is listed here. Installed so far in this review: `librosa` 1.0.1 for CorpusMosaic
(2026-12-12; it brought numba, llvmlite, scikit-learn, soxr, pooch, joblib and their own
dependencies). For Corpus Concatenative Codec (2026-12-12): `torch` 2.15.0+cpu and `torchaudio`
2.11.1+cpu (CPU builds, from download.pytorch.org), `encodec` 0.1.1 and `descript-audio-codec`
1.0.0, with their dependencies (descript-audiotools, einops, julius, matplotlib, tensorboard,
protobuf, ipython and others; the venv grew to 1.7 GB). On first use the codecs download their
models: EnCodec 89 MB to `~/.cache/torch/hub`, DAC 293 MB to `~/.cache/descript`. For Wave Gesture Path Performer (2026-12-13): `mido` 1.3.3 and `python-rtmidi` 1.5.8.
For Interactive Vocal Tract Lab (2026-12-22): `PySide6-Essentials` 6.12.1 (with shiboken6),
`pyqtgraph` 0.14.0 and `praat-parselmouth` 0.4.7, the installer's optional Qt group.

| Script | Needs | Status |
|---|---|---|
| `py/DDSPNeuralDrawingSynthesizer.praat` | `ddsp`, `gin` (several GB via TensorFlow) | waits (user, 2026-12-11) |
| `py/DDSPNeuralRevoicing.praat` | `ddsp`, `gin` | waits (user, 2026-12-11) |

## Parts of scripts

| Script | Left out | Why |
|---|---|---|
| CHORD DETECTION | its TextGrid editor | chords come back as markers |
| Pitch Loop Finder | its TextGrid editor | loops come back as markers |
| Sonic Syntax | its TextGrid editor; Output_tier_name (fixed "Boundaries") | phrases come back as markers |
| Scala Scale Auralizer | "Reuse last scale", "Choose from AudioTools library" (its search pages), the curated list and the A/B list of archive scales | replaced by the Scale / Compare with drop-downs (bundled scales and your own .scl files) |
| Scala Scale Auralizer | the notes "Reuse last scale is the default…" and "Curated_scale is used only when…" | they described the removed options |
| Chladni Resonance Lab, Audiovisual Sonification, Ikeda audiovisual | running inside shinui | they open in Praat's own window; nothing comes back into shinui |
| Spatial Dramaturgy Composer | Praat's RealTier editor and its "Draw the dramaturgy" page | the curve is drawn in shinui (Show details was left out until 2026-12-14, when the page toggles were restored) |
| Peephole Montage | its Demo window session (click marks, steppers, preview, commit) and Output_name | shinui's markers are the peepholes; the settings are panel rows |
| Stochastic Composer | the script itself (shinui's own panel does the work); "Send arrangement to Ableton Live"; MP3/AU/NIST corpus files | native panel; Live Bridge left out |
| Spectral Inharmonicity Analyzer | Save_WAV on the Bell synthesis page; Bell_options_dialog (the page shows in Bell Analysis mode) | Apply makes the file; the page has its own mode |
| Gestural Interplay | Keep caches between runs, Use analysis cache, Audio cache MB, Cache action, Validation folder (and their notes) | each shinui run starts a fresh Praat; validation is a developer check |
| Gestural Correspondence / Interplay | nothing now: the toggles that open their settings pages were left out until 2026-12-14, when the page toggles were restored | — |
| Kotoński FSM Event Generator | nothing now: Advanced_settings was left out until 2026-12-14, when the page toggles were restored (the pages show by engine with it ticked) | — |
| Bolero Delay Machine | Live – microphone, the two device utilities, and the live-only rows (Sample_rate, Session_minutes, Feedback_protection, Calibration_sound, Input/Output_device, Live_prospective_duration_s) | offline only (decided) |
| GranularNavigationEngine | its folder dialog during the run (the folder is a required row); the notes "(Leave blank to pick a folder with a dialog)" and "(Manual Width/Inertia are used only with Custom)" | the preset fills Width and Inertia (decided) |
| PlayMultichannel | its play_device.cfg (the panel keeps the device) | the file would be written into the plugin checkout |
| MatterGestureBridge | its Matter file dialog (a file row answers it); Play_result | the row is required (decided) |
| LatentSTFTDecoder | Play_result | the panel's preview plays the result |
| Wave Gesture Path Performer | its folder dialog during the run (the folder is a required row); the "get ready" prompt with its comments "When you click Start, the Ns countdown begins (you'll hear ticks)." and "Recording starts on the HIGH beep and lasts Ns; a LOW beep ends it."; the "Take N complete / Record another take?" prompt; Praat's own Play of the take | Record take starts the countdown; no Start button and no audible beeps on Linux; Record take again for another take; shinui plays the take while Auto_play is on (decided) |
| Relational Gesture Diffusion | its two folder dialogs during the run and their notes' "blank = …" parts; Keep working files; Play_result; the TextGrid's silences and its triplets and coupling tiers | folders are rows; shinui deletes each run's folder; the preview plays the result; only the gestures become markers (decided 2026-12-22) |
| Interactive Vocal Tract Lab | the Praat-only results (VocalTract, Spectrum, Formant, Tables, VocalTractTier); Keep_session_files; the note "Select one Sound (or none), press OK…" | shinui can't show those objects and deletes each run's folder (decided 2026-12-22) |
| VoidMosaic | its folder dialog during the run (the folder is a required row); the note "(Leave blank to pick a folder with a dialog)"; Play_result | the row is required; the preview plays the result (decided) |
| SelfReflectiveFeedback | Play_after_each_iter; the pause between iterations and its "Iterate once more (pause again)" option (a Next_action row answers it before the run) | the preview plays the result; a run cannot pause (decided) |
| Rhythmic Imprinting | Play_result; Export_diagnostic_data (gesture and mapping TextGrids, mapping and schedule Tables); the optional listener-anchor Table (a_time, b_time) | the preview plays the result; shinui cannot show those objects; the anchors are for evaluation only (decided) |
| Envelope Editor | its Python (Tk) editor window, with its waveform strip, zoom and "Wave in lanes" toggle; its Audition button and the Play again / Tweak again / Keep dialog | the lanes are drawn in shinui's curve editor over the waveform; the panel's preview replaces the audition loop (decided) |
| Corpus Concatenative Codec | Draw mode's Demo window: its corpus-brightness shading and histogram, and its Undo/Reset/Stretch/Sine/Triangle/Angular/cycles/Faster/Slower/Preview buttons; Import_textgrid (locked off); the Polyphonic layers source copy; the note "Leave the folder empty to choose it in a dialog."; the stems folder dialog (the folder is a required row); Play_result | the contour is drawn in shinui's curve editor; the grains would be too many markers (decided) |
| CorpusMosaic | its folder dialog during the run (the corpus folder is a required row); Praat's trust question (granted in shinui's run copy) | panel rows instead of dialogs |
| Bolero Delay Machine | Save_performance, Save_folder; the plan review dialog; the "Ask" choice of If_returns_exceed_the_window; Praat's trust question | replaced by "Open the repetitions as files"; the review goes to the Report; trust is granted in shinui's run copy |

## Spaghetti CDP processes left out (2026-12-28)

- Glide Between Moments (`morph glide`): shinui has it as Spectral Bridge.
- Reverse Tails (`distmore segsbkwd 1`): shinui has it.
