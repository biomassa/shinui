# Notes for src/model/praat/

This file loads when Claude works under `src/model/praat/`. The root CLAUDE.md has the project-wide rules.

## Bumping praatAudioTools: `scripts/bump-praat.sh`

Run this for a bump, not the steps by hand. It moves the pin, sets `PINNED_COMMIT` in `setup.sh`,
regenerates the catalog, regenerates the Vector Chain presets into `docs/vector-chain-presets/` and
installs them into the user's chain folder (the user wants that automatic), and lists the scripts
upstream changed. Two tests catch a step done by hand and forgotten:
`praat_setup_commit_matches_the_catalog` and `the_vector_chain_presets_match_the_catalog` (each
preset's first line names its source commit, and every step must carry one value per catalog
parameter). The script does not judge hoists or new pause dialogs, run Praat, or commit.

## Image input: the Praat `Photo` processes (`IoKind::Photo`, `ui/photo.rs`)

Four praatAudioTools scripts turn a **picture** into sound (Percussive / Spectral /
Brightness-Controlled / plain Photo Sonification). Before this they were the whole
`non_sound_input` exclusion category. They are the only input kind with **no audio on either side**:
they read a Praat `Photo` object and *generate* a Sound from it.

**PNG only. This is Praat's limit.** Praat links `libpng` and no other image library. A JPEG or TIFF
fails with `Error reading PNG file`, and a BMP/GIF/PPM with `not recognized` (checked against the 7.0
binary; `ldd` shows only `libpng16`). So `PHOTO_EXTENSIONS` is `["png"]` and there is **no
transcoder**. A picker that lists a file Praat refuses moves the failure from a glance to a run that
has already taken time. Adding jpeg/gif/bmp/tiff/webp support to the `image` crate was measured at
+1.03MB on a 12MB binary and +11 crates, and rejected.

**Why an `IoKind` and not a `ParamKind::FilePath` param.** Praat matches a script's `form` fields to
`runScript:` arguments strictly by position *and count*, so an extra argument is a hard error. The
path must go to the **driver's** own form. That makes it a property of the run, like the input WAV,
not of the parameter list. `DriverOptions::photo_input` emits `infile Photo_file` and
`photo = Read from file: photo_file$`, and includes `photo` in the `selectObject:` line. The scripts
find it with `numberOfSelected("Photo")`, so reading it without selecting it fails the same as not
reading it. The form order (inputs, photo, output, picture) and the argv order in
`runner::run_job_body` are one decision written in two places.
`the_photo_infile_sits_between_the_sound_inputs_and_the_output` checks that they agree.

`praat_input_count` returns **0** for it, like `IoKind::None`: these run with no document open, and
because they are in the `Generative` group their output goes to a new buffer
(`App::praat_opens_new_buffer`). The path is in `PraatJob.photo_path`, not in the plan, because it is
the one input path the runner does not own and so must never delete.

**The picker.** `CdpPhotoInput` uses the *same* single extra-input row as `CdpSecondInput` and
`CdpVariadicInput` (an `IoKind` is exactly one of the three), so no focus index moved.
`cdp_has_extra_input` got a third argument instead of the dialog getting a fourth row. Enter opens
`CdpPhotoPicker`: a `FilePanel` plus a preview pane.
- `ui::photo::load` caches by path, so a redraw costs nothing and only *moving* the highlight
  decodes.
- It scales to `MAX_PREVIEW_DIMENSION` (1024, chosen by what a keypress may cost) and **never
  crops**. `praat::picture` crops a figure to its ink, but a photograph has no page white, and
  trimming it would remove what the user chose.
- Two guards limit the decode (file bytes and pixel count), because a PNG decodes to `w*h*4` bytes
  however small the file is.
- The blit uses `Resize::Fit`, not the `Scale` of the picture popup. Upscaling a small image past its
  own pixels would misrepresent what the scripts read, because the analysis grid samples the real
  columns of the source.
- Without terminal graphics, the pane shows dimensions and file size.

An image not yet picked is a `cdp_params_blocker`, shown inline when the dialog opens, with
Preview/Apply dimmed. Otherwise Apply would seem to do nothing: the script calls `exitScript` and the
driver reports only "produced no Sound object".

The converter's `PHOTO_INPUTS` allowlist exempts these four from `non_sound_input` and emits
`input = "photo"`. It is narrow on purpose: it answers only that rule, so one of these scripts that
also opened a GUI or hardcoded a path would still be excluded for that.

## The `Praat+CDP` group (upstream's `CDP/` folder, `rewrite::rewrite_cdp_engine`)

These nine scripts analyse with Praat and process with CDP through upstream's
`internal/cdp_engine.praat`. The engine looks for programs only in `CDP/engine/<platform>`, and
upstream ships Windows `.exe` files alone. So each script runs as a copy with `cdpx_engineDir$`
assigned from `config.cdp_dir`, its `include` and its `@cdpx_init` folder pointed back at the
plugin (the process tables are there), and every bare `Play` removed, because the Chains and
Compositions play unconditionally. `cdp_params_blocker` dims Apply without a valid `cdp_dir`.
`specfnu` stages stop with CDP's "No valid pitch found" on a plain tone, which is why two of them
use the long fixture in the smoke sweep.

## Rewriting a Praat script before it runs (`model/praat/rewrite.rs`, `python.rs`)

There are four separate reasons to run a **copy** of a plugin script instead of the submodule's
file. The copy goes into the job's temp directory next to the generated driver, and the original is
not changed. The copy is written **once**, with the passes the plan needs applied in sequence.
`Semantic_timbre_retrieval` needs two of them; that replaced an earlier design with one writer per
reason sharing a filename.

**Pause dialogs** (`rewrite_pause_blocks`). Praat allows one `form` per run, so an author who needs a
second page of settings must use `beginPause`. Under `--run` that does not block; it **segfaults**
(exit 139, praat 6.6.30). Each block becomes plain assignments to the variables it would set, with
values from this app's dialog. `PAUSE_HOISTS` in the converter is the allowlist. `praat_pause_block`
on a param tells the value which block it belongs to.

A page left out of the dialog is deleted, unless the run can still reach it. Then the hoist lists it
in `keep_blocks`, and the catalog's `praat_pause_keep` gives the lines that replace it: each field
set to its own seed, which is what pressing the default button without an edit does
(`rewrite_pause_blocks_keeping`). Babbitt's "target duration not reachable" prompt is the case:
deleted, the script stopped on an unknown variable instead of with its own message.

**Folder choosers** (`rewrite_directory_choosers`). `chooseDirectory$` fails the same way. This app
can handle it better than Praat: `ParamKind::FolderPath` has a real picker, and
`cdp_validate_fields` blocks Apply until a folder is chosen, so the value is never empty.
`DIRECTORY_HOISTS` is the allowlist and `praat_directory_var` names the `$`-variable the call
assigns. Two differences from a pause hoist are intended:
- A *missing* chooser is an error, not a deletion, because the param exists only because of that call.
- The detector has its own `folder_chooser` exclusion slug instead of `gui_blocking`, so hoisting the
  chooser cannot excuse an editor window in the same script.

Four other scripts reach a chooser only as a fallback for a blank folder field (`if dir$ = ""`). They
get a `GUI_BLOCKING_OVERRIDES` entry instead: there is nothing to hoist, the field is already a
param, and an empty one blocks Apply. Recognizing this pattern keeps the hoist table limited to
scripts that need it.

**Interpreter selection** (`python::rewrite_for_venv`). A `py`-group script finds its own
interpreter, with an absolute path on macOS, where `PATH` cannot reach it. Every such assignment is
pointed at the app-owned venv. `defaultDirectory$` is set to the original script's folder, because 33
of the scripts find their `.py` helper relative to themselves.

**A pause label that names the wrong variable** (`PAUSE_VARIABLE_FIXES`). Praat names a pause
field's variable after its label. If a script renames the label but not the places that read the
variable, the control changes nothing, in stock Praat too. Three such fields came in the 2026-08-10
Time/Granular rework (`Magnetic_Tape_Degradation`: *HF loss per generation* and *Scale peak
ceiling*; `HFD-Driven_Time_Warping`: *Silence gate dB relative RMS*). This pass fixes someone else's
bug instead of working around a Praat limit, so it must **give way to upstream**.
`corrected_variable` finds the defect again in the script it gets, and rewrites only while the
label-derived variable is read *nowhere* and the named variable *is* read. If upstream fixes the
script in either direction (reads renamed to match the label, or label renamed to match the reads),
the check stops matching and the script runs as written, with no change here.
`every_pause_variable_fix_is_still_needed` fails when an entry stops applying, so a stale entry is
deleted and not kept. Entries are keyed by label only, because the check gives the precision: a
different script that uses the same label correctly fails the check.

The inputs of all four passes are in the catalog (block indices, field labels, variable names), so
the risk is a submodule bump without a converter run. A renamed chooser or a deleted block fails
loudly (`MissingDirectoryChooser`, `MissingBlock`). A *reordered* pause block would not; the smoke
sweep is for that.

**Delete is on `Del`.** Deleting a saved preset, a chain step or a bank envelope uses `Del`, not `d`.
A destructive letter key is one typo away from the letters typed into the search box next to it.
The one exception is the envelope editor: there `Del` removes the selected breakpoint (the common
action, which keeps the key), and deleting the saved envelope preset stays on `d`. Its hints bar
says so. In the bank pane, `d` still means *duplicate*.
