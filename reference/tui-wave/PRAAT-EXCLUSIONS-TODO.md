# praatAudioTools exclusions — revisit plan

Working TODO, kept on disk so a later session can pick this up cold. Companion to
`docs/praat-excluded-scripts.md` (generated, do not hand-edit) and
`scripts/convert_praat_audiotools.py` (the converter that produces it).

Status legend: `[ ]` not started · `[~]` in progress · `[x]` done · `[-]` deliberately dropped

This file is the result of a research pass on 2026-08-03; every finding here was checked
against the real scripts and, where stated, against the real `praat` binary (6.6.30).
Decisions marked **QUESTION** are still open. Section 4b records the ones already taken.

---

> ## ✅ DONE 2026-08-03 — pause hoisting, and the three scripts that needed it
>
> `Sidechain_Feedback_VCA`, `Universal Convolution Generator` and `Polyphonic_Improviser` all
> ship. **All 11 resulting entries run clean against the real Praat binary** (383 ran, 16
> failed — a failure list byte-identical to the pre-hoist baseline, so no regressions).
>
> What was built, and the three rules the scripts forced, each verified rather than assumed
> and each silent if wrong:
>
> - **`ParamDef.praat_pause_block`** tags a param hoisted out of a `beginPause` dialog.
>   `model::praat::rewrite` replaces each block with assignments in a **copy** of the script
>   written to the job's temp directory; the submodule original is only read. The driver calls
>   the copy by bare filename, since `runScript:` resolves a relative path against the calling
>   script's folder and the driver is its sibling there.
> - **Praat lowercases only the *first* character of a label.** `Output_Gain` → `output_Gain`.
>   Sidechain reads that on line 943; anything else is "Unknown variable" at run time.
> - **An `optionmenu` sets two variables**, numeric and `$`. Sidechain tests
>   `multichannel_policy = 3` *and* `spatial_Mode$ = "Mono"`, so emitting one without the
>   other breaks it.
> - **`clicked` takes the dialog's default button, not 1.** Polyphonic ends
>   `endPause: "Cancel", "OK", 2, 1` then runs `if clicked = 1 … exitScript` — assuming 1 would
>   have made every run a silent no-op that still produced audio.
>
> `Universal Convolution Generator` became **nine entries**, one per algorithm (`split_on` in
> `PAUSE_HOISTS`), each showing step 1's five shared params plus its own three to six. Its
> `Algorithm` field survives as a locked one-option choice because the rewrite reads it to set
> `algorithm$`, which every `if algorithm$ = "…"` guard tests.
>
> Two tests carry the weight the smoke test cannot: a rewrite that *dropped* the hoisted values
> would still exit 0 and still produce audio — just the default sound every time — so
> `a_hoisted_value_reaches_the_script_that_will_run` checks a typed value is present in the
> script that would run, and absent from the argument list. `Polyphonic_Improviser` gave a free
> oracle: its `else` branch already assigns the same variables to the same defaults, so the
> rewrite is checked against what the script itself does.
>
> **Still open from 2c:** nothing. `PAUSE_HOISTS` is an allowlist, so a fourth script wanting
> this needs an entry and a read-through, deliberately.

> ## ⚑ (historical) NEXT PASS — highest priority, user-flagged (2026-08-03)
>
> **`Distortion/Sidechain_Feedback_VCA.praat` and `Reverb/Universal Convolution Generator.praat`
> are VERY IMPORTANT.** They are to be implemented in the *next* pass, together with whatever
> scaffolding they need — they are not "nice to have once everything else is done".
>
> That scaffolding is **pause hoisting** (section 2c), and it settles **Q2: yes, build it.**
> Concretely it needs:
>
> 1. A parser for `beginPause` … `endPause` blocks in the converter. They declare fields with
>    the same syntax as a `form` (`comment` / `real` / `positive` / `integer` / `boolean` /
>    `optionmenu` + `option`), so the existing `parse_form` should be generalised rather than
>    duplicated.
> 2. Those fields hoisted into the catalog entry as ordinary params, appended after the real
>    `form`'s own, so one dialog in this app covers what Praat spread over two.
> 3. A **rewritten copy** of the script run from the job's temp directory, with each pause
>    block replaced by plain variable assignments and the `clicked = endPause: …` line
>    replaced by the value meaning "OK". Today `model/praat/driver.rs` calls the plugin by
>    absolute path via `runScript:`, so the script runs in place out of the checkout — this is
>    the part that changes.
> 4. Care with `Vector Chain` scripts, which locate sibling scripts through
>    `preferencesDirectory$`; a copy that has moved must still resolve those.
>
> Notes specific to the two targets:
>
> - **Sidechain_Feedback_VCA** — one unconditional block, `beginPause: "… (2/2) - Spatial,
>   Output & Debug"` ending `clicked = endPause: "Continue", 1` (a single button, so there is
>   no Cancel path to model). The script's own comment explains the shape: Praat allows only
>   one `form` per script, so page 2 had to be a pause. This is the simpler of the two and is
>   the right one to build the mechanism against.
> - **Universal Convolution Generator** — **10** blocks: step 1 picks an algorithm
>   (`beginPause: "Universal Convolver - Step 1"`), then one settings block per algorithm
>   (`"Settings: Accelerando"`, `"Settings: Bouncing Ball"`, …). Only one settings block is
>   reached per run, so the hoisted params are **mode-dependent** — the same shape as a CDP
>   process whose params differ per mode. Worth checking whether it is better modelled as ten
>   catalog entries (one per algorithm) than as one entry with conditional params.

---

---

## 0. The two gates, and what each really is

The converter rejects a script for one of two reasons relevant here.

**`gui_blocking` (28 scripts)** — one regex over the whole file:

```
beginPause | pauseScript | demoShow | demoWaitForInput
| chooseReadFile$ | chooseWriteFile$ | chooseFolder$
| \bdemo\s | ^\s*(View & Edit|Edit)\s*$
```

Confirmed against the real binary that the underlying concern is real: a script
containing `beginPause` … `endPause` run under `praat --run` **segfaults** (exit 139,
core dumped — it tries to open a GTK window with no display). It does not merely hang.

But the regex matches **anywhere in the file, including comments and string literals**,
which is where most of the false positives come from.

**`unparseable_form` (25 scripts)** — any `sentence`/`word`/`text` form field. The
converter's own comment claims "none of these carry a value a user would want to vary
anyway (they are labels and filenames)". Having read all 24 distinct scripts: that is
wrong. Most are number lists that are the whole point of the process.

---

## 1. What is already built (do not rebuild)

- `DriverArg::Text(String)` — `model/praat/driver.rs`. The driver already writes quoted
  string arguments into the plugin script's `form`, and already knows the typing rule
  (numeric fields take bare literals, text/optionmenu fields take quoted strings). Only
  `ParamKind`/`ParamValue`/the editor are missing on the text side.
- `ParamKind::FilePath { extension }` + `CdpField::FilePath` + `App::open_cdp_file_picker`
  — a working file picker that reuses `FilePanel`, opened with `b`, blocks Apply until
  picked, preselects the current pick on reopen. Used today only by `.matrix` params.
- `ParamKind::Table` — a multi-column numeric grid editor with per-column bounds.
- `preset_param` / `preset_custom_option` / `script_presets` — the mechanism for a Praat
  script that implements presets internally as an `if preset = 2 … elsif` chain.
- `SILENCE_RE` in the converter already forces any `^(play|draw|show|visuali|demo|open_|
  export)`-prefixed boolean to default **off**.

---

## 2. `gui_blocking` — the 14 named scripts, by what actually blocks them

### 2a. Pure false positives — the regex matched a comment or a log string `[x]` DONE 2026-08-03

Nothing in these scripts opens a window. Each matches only `\bdemo\s` or a `beginPause`
mentioned in prose.

- [ ] `Generative & Synthesis/AM_Additive_Synthesis_Generator.praat` — matches `demo ` inside
      `appendInfoLine: "Generating melody demo (major arpeggio)..."`
- [ ] `Generative & Synthesis/Subtractive_Synthesis_Generator.praat` — matches a comment,
      `#   - Bass line demo mode`
- [ ] `Generative & Synthesis/Vector_Synthesis.praat` — matches `demo ` inside a log string
- [ ] `Time & Granular/Reich_Generator.praat` — matches `demo ` in two comments only
- [ ] `Time & Granular/Dramaturgical_Structure_Composer.praat` — matches `beginPause` in two
      comments, one of which says the pause block was **removed**:
      `# - FORM: beginPause second-dialog removed. All settings`

**Fix:** make the converter's scan comment- and string-aware, and drop the `\bdemo\s`
pattern (`demoShow`/`demoWaitForInput` are already matched by name; a bare `demo ` is
nearly always prose). This is the cheapest change in this document and unblocks 5 of the
14 named scripts by itself.

**Shipped 2026-08-03.** `code_only()` in the converter blanks comment bodies and string
contents before the `gui_blocking` patterns run, and `demo` is anchored to statement
position (`^\s*demo\s`) since Praat's `demo` is a command prefix and can only start one.

**A trap worth remembering:** the first cut ran *all three* detectors over `code_only`,
which silently disarmed `hardcoded_path` and `non_sound_input` — both look for the contents
of string *literals* (a path in a `Read from file:` argument, an `exitScript: "Please select
a Photo object"`), which is exactly what `code_only` blanks. The regenerated exclusion list
lost both categories entirely and their seven scripts fell through to whatever detector
fired next. Detectors now declare `CODE` or `RAW`. Caught only by diffing the regenerated
list against the old one — regenerate and diff, never just eyeball the count.

**Result:** 352 → 357 included, 128 → 123 excluded. Six freed from `gui_blocking`: the five
above plus `Spatial & Surround/Multitrack_Router.praat` (an unlooked-for sixth), which then
correctly re-lands in `unparseable_form` for its `sentence Seq` field, so five are newly
usable.

**Verified by running them**, not just by reading them — `TUI_WAVE_PRAAT_SMOKE=1`, the full
357-script sweep: four of the five run clean. The fifth,
`Dramaturgical_Structure_Composer`, refuses the fixture on its merits — *"Sound too short
(< 20 s). Need longer material for structural analysis."* — which is the same class as the
14 pre-existing fixture refusals in that sweep ("Input must be stereo", "No loops found"),
not a catalog defect. Total went 14 → 15 failures, all accounted for.

### 2b. `beginPause` behind an off-by-default "advanced settings" toggle `[x]` DONE 2026-08-03

The pause block is a second dialog holding advanced parameters, guarded by a boolean the
script itself defaults to `0`, and which `SILENCE_RE` (`^show`) would force off anyway.

- [ ] `Generative & Synthesis/FM_Texture_Generator.praat` — `boolean Show_Advanced_Settings 0`
      → `if show_Advanced_Settings` → `beginPause: "Advanced DX7 Parameters"`
- [ ] `Time & Granular/HFD-Driven_Time_Warping.praat` — `boolean Show_advanced_settings 0`
      → `beginPause: "Advanced HFD Parameters"`
- [ ] `Time & Granular/Magnetic_Tape_Degradation.praat` — `boolean Show_advanced_settings 0`
      → `beginPause: "Advanced Tape Physics"`

**Fix — corrected 2026-08-03.** The toggle must **not** be omitted. Praat fills a script's
`form` fields *positionally* from `runScript:`'s arguments, so dropping a param shifts every
argument after it and silently feeds each field the neighbouring field's value. The param
has to stay and keep arriving as 0.

The right shape already exists: `App::praat_draw_toggle_blocked` /
`praat_draw_toggle_blocked_message` render a drawing toggle **greyed and un-tickable** when
the terminal has no graphics, with a message naming the parameter and the fix. Generalise
that to "this toggle opens a Praat dialog this app cannot show" and the three scripts are
safe — the param is still emitted, always as 0, and cannot be turned on.

Contrast with 2d, which needs no app change at all: Praat matches an `optionmenu` by its
**label**, not its index (the catalog stores labels verbatim and `DriverArg::Text` carries
them), so dropping an option from a choice shifts nothing. Options can be dropped in the
converter; params cannot.

**Shipped 2026-08-03**, covering 2b and 2d together (361 included, 119 excluded):

- `GUI_BLOCKING_OVERRIDES` in the converter — a per-script table saying *which* construct is
  unreachable, *why*, and what the entry must do to keep it that way. It overrides a static
  detector with a reachability argument, so every entry carries the argument in prose.
  Answers `gui_blocking` only: a script also tripping `hardcoded_path` or `non_sound_input`
  stays excluded for that.
- `apply_gui_override` validates every name it is given and returns a *problem* rather than
  silently missing. A stale override (upstream renames `Show_advanced_settings`, or rewords
  a dropped option) re-excludes the script with `override is stale: …`. This is the one
  failure mode that costs a segfault instead of an error message, so it fails loudly.
- Dropping an option **re-resolves the default index** against the surviving list. The
  default is an index into the *old* options, so dropping anything before it would silently
  change which mode runs. Covered by a direct test of the helper.
- `ParamDef.opens_praat_dialog` + `praat_toggle_block` in the app: one free function stating
  when a Praat toggle is dead, called by all three sites that care (Space, click, renderer).
  They previously each computed it, and the renderer's copy was inline — a row that renders
  live but refuses the key reads as a broken keyboard.
- The refusal message for this reason offers **no fix**, unlike the graphics one: there isn't
  one. Asserted by a test that the message does *not* mention graphics.
- `a_dialog_opening_toggle_is_always_a_toggle_defaulting_off` checks the real generated
  catalog: a locked toggle defaulting `true` would open the dialog on every run with no way
  to turn it off.

**QUESTION (Q1):** the advanced parameters are then permanently at their script defaults.
Acceptable, or should the converter *hoist* the pause block's fields into the catalog as
ordinary params (see 2c, which needs the same machinery)?

### 2c. `beginPause` on the default path — needs real work `[ ]`

- [ ] `Time & Granular/Polyphonic_Improviser.praat` — guarded by `if preset = 1`, and
      `optionmenu Preset: 1` makes **option 1 ("Custom") the default**. So the shipped
      defaults would segfault. Options 2-7 are named presets that skip the block entirely.
      Cheap fix: drop "Custom" from the choice and default to option 2.
- [ ] `Distortion/Sidechain_Feedback_VCA.praat` — an **unconditional** second dialog
      (`beginPause: "… (2/2) - Spatial, Output & Debug"`, ending `endPause: "Continue", 1`).
      The script's own comment explains why: Praat allows only one `form` block per script,
      so the author used a pause for page 2. Nothing gates it.
- [ ] `Reverb/Universal Convolution Generator.praat` — **10** `beginPause` blocks: a
      pause-driven multi-step wizard (step 1 picks an algorithm, then one settings dialog
      per algorithm). The hardest of the set; only one settings block is reached per run.

**Fix (the "pause hoisting" mechanism):** a `beginPause` block declares fields with exactly
the same syntax as a `form` (`comment` / `positive` / `real` / `optionmenu` / `boolean`).
The converter could parse those into extra catalog params, and the runner could run a
**rewritten copy** of the script — pause block replaced by plain variable assignments —
from the job's temp directory.

Feasibility note: the driver calls the plugin by absolute path via `runScript:`
(`model/praat/driver.rs`), so today the script runs **in place** out of the checkout. A
rewrite means copying it to the temp dir first and pointing `runScript:` there. That is a
contained change but it is a change, and `Vector Chain` scripts locate siblings through
`preferencesDirectory$`, so a moved copy must keep resolving those.

**QUESTION (Q2):** is pause hoisting worth building for 3 scripts (plus better handling of
the 3 in 2b)? Or ship 2a/2b now and leave 2c excluded with a sharper reason?

### 2d. `View & Edit` behind one option of a choice `[x]` DONE 2026-08-03

- [ ] `Spatial & Surround/Advanced_Stereo_Panner.praat` — the editor opens only under
      `if pan_mode = 8` (a two-pass "draw the pan curve by hand" mode). The other 7 pan
      modes never touch it.

**Fix:** drop option 8 from the `pan_mode` choice. Unlocks a 1248-line script with 7
working modes. Same shape as the Polyphonic_Improviser fix — worth a shared converter
mechanism: *"exclude these option indices from this choice"*.

### 2e. `chooseFolder$` — needs no new mechanism at all `[ ]`

- [ ] `AI & Adaptive/Bayesian_Drone_Weaver.praat` — `sentence Folder` (line 183)
- [ ] `AI & Adaptive/Gesture-Based_Hard_Quantization.praat` — `sentence Folder_path` (line 165),
      plus `Reference_filename` and `Voice_levels_dB` (`0 -3 -5 -7`, a 3a number list)

Checked the branch rather than assuming: in **both** scripts the `chooseFolder$` call is a
*fallback for a blank form field*, and both say so in the same comment —

```
# Mirrors VoidMosaic: use the typed path, or fall back to a dialog when
# the field is left blank.
folder$ = replace_regex$(folder$, ...)
if folder$ == ""
    folder$ = chooseFolder$: "Select folder with audio clips"
endif
```

So supplying a folder path means the dialog **never opens**. These two are not a
`gui_blocking` problem at all — they are section 3d's folder-picker work, and they are
also `unparseable_form` cases (that `sentence Folder` field is why they would have been
rejected anyway). No pause hoisting needed. Both scripts move to 3d.

---

## 3. `unparseable_form` — the 25 free-text scripts, by what the field holds

Read every one. They fall into five groups, and only one is genuinely "labels and
filenames" the way the converter's comment assumes.

### 3a. Number lists — the largest group, and the process's actual content `[x]` DONE 2026-08-03

Each is a delimited list of numbers. The delimiter varies and that matters.

| Script | Field | Default | Delimiter |
|---|---|---|---|
| `Dynamics & Envelope/Sample-and-Hold_Processor` | `Pattern` | `1 0 1 1 0 1 0 1` | space |
| `Filter & Color/GRM-Style_Resonator` | `manualFrequencies`, `ratioList` | `300 520 890 1440 2330 3770` | space |
| `Filter & Color/Harmonic_Remover` | `Overtone_numbers` | `2,4,6` | comma |
| `Filter & Color/LPC_Excitation_Lab` | `Layer_ratios` | `1.0, 1.5, 2.0, 2.7` | comma + space |
| `Pitch/Pitch_Morphing_Between_Targets` | `Target_pitches` | `0_12_-8_15_-12_20_5_-5` | **underscore** |
| `Pitch/Rhythmic_Pitch_Percussion` | `Rhythm_pattern` | `1_0_1_1_0_1_0_1_1_0_0_1` | **underscore** |
| `Pitch/Undertone Field` + `Undertone_Field` | `Custom_denominators` | `2,3,5,7` | comma |
| `Spatial & Surround/Mix_Multi-Channel_to_Stereo` | `Manual_pan`, `Manual_gain` | `0 0.5 1` / `1 1 1` | space |
| `Time & Granular/Total_Serialism_Machine` | `Series_values` | `0,10,7,11,3,8,1,9,2,5,6,4` | comma |
| `Spatial & Surround/BPM_Panning` | `Accent_grid` | `1010100110101001` | **none — bit string** |
| `Modulation/Hexaphonic Serial Audio Processor` | 6 × 12-tone rows | `0 3 7 11 2 6 9 1 5 8 4 10` | space |

**Fix:** a new `ParamKind::NumberList { separator, min, max, integer, … }` rendering the
existing list editor and joining with the script's own separator on the way out. The
`Hexaphonic` script's six rows are a 6×12 matrix and map straight onto the **existing**
`ParamKind::Table`. `BPM_Panning`'s `Accent_grid` is a bare bit string — a toggle row, or
a `NumberList` with an empty separator.

**Shipped 2026-08-03.** 361 → 372 included, 119 → 108 excluded — all 11 scripts, 18 params.

- `ParamKind::NumberList { separator, min, max, step, default, integer }`. Its own kind rather
  than CDP's `required_list` flag, which carries invariants this does not want (demands
  `automatable = true`, starts empty on purpose, blocks Apply until filled — all correct for a
  CDP datafile the user must author, all wrong for a field whose script ships a working
  default). The **editor is shared**: it builds the same `CdpField::List`, seeded rather than
  empty, so the list UI, bounds handling and rendering are reused rather than rebuilt.
- `parse_number_list` in the converter is deliberately strict — every token must parse as a
  float and there must be at least two. That rejects `sin(1/x)`, `psi, phi, theta`,
  `Kemar_HRIR/`, `start_x=-1.0 start_y=0.0` and the L-system alphabets, all of which contain a
  candidate delimiter but no numbers. A false positive would turn a working free-text field
  into a numeric editor that cannot express what the script wants.
- Separators are stored per param and written back **verbatim** — `" "`, `","`, `", "` and
  `"_"` all occur, and the receiving script splits on exactly one of them. `", "` is tried
  before `","` so `1.0, 1.5, 2.0` does not leave a leading space on every entry but the first.
- Integer-ness is inferred: a twelve-tone row and a rhythm pattern edit much better as whole
  numbers, a ratio list does not.
- `BPM_Panning`'s `Accent_grid` (`1010100110101001`, one digit per sixteenth) is **still
  excluded** and that is deliberate: auto-detecting an empty separator is indistinguishable
  from a plain sixteen-digit number, and guessing would turn any large integer default into a
  list of digits. It needs an explicit per-script override.

**Found while doing this — a pre-existing silent data loss.** Upstream ships eight pairs of
scripts whose names differ only in punctuation (`Whisper Morph.praat` / `Whisper_Morph.praat`,
`Stereo_Shimmer.praat` / `stereo_shimmer.praat`, `8-Channel movements.praat` /
`8-Channel_Movements.praat`, …). `key_for` slugified both halves to the same key, and
`CdpCatalog::load` treats a repeated key as an **override** — which is how a user catalog
replaces a built-in entry — so the second silently replaced the first. Eight processes never
reached the browser, seven of them long before this pass. They are not duplicate files: every
pair differs by hundreds of lines (`Self-Similarity Spectral Resynthesis` by 2238), so each is
a genuinely different process.

`disambiguate()` now suffixes colliding keys *and* titles in sorted-path order (stable across
runs), prints what it renamed, and `main` asserts no duplicates survive. The catalog now loads
all 372 entries instead of 364. `builtin_keys_are_unique` could never have caught this — it
inspects the *loaded* catalog, where the override has already happened.

### 3b. `key=value` config strings — numbers in disguise `[ ]`

| Script | Field | Default |
|---|---|---|
| `Spatial & Surround/DBAP_with_Movement_Control` | `Linear_path` | `start_x=-1.0 start_y=0.0 end_x=1.0 end_y=0.0` |
| | `Lfe` | `lowpass=100 level=0.4` |
| `Spatial & Surround/Physics-Based_Stereo_Dynamics` | `Physics` | `h0=1.2 v0=6.0 grav=9.8 rest=0.75 bounces=8` |
| | `Pan_path` | `start=-0.9 end=0.9 cycles=2` |
| | `Geometry` | `width=3.0 listener=4.0 ref=1.0` |

Every one of these is a fixed set of named numbers. The best outcome is **not** a text
field: expand each key into its own `Number` param with a proper range and slider, and let
the converter reassemble the `k=v k=v` string at plan time. The user gets five labelled
sliders instead of a string to type without typos.

**QUESTION (Q3):** worth the per-script converter table (each script's key set is bespoke),
or accept a free-text field for these five?

### 3c. Genuinely symbolic — free text is the right answer `[ ]`

- [ ] `Generative & Synthesis/Chaotic_Function_Generator` — `Custom_formula` = `sin(1/x)`,
      an arbitrary **Praat formula**. Cannot be anything but free text.
- [ ] `Pitch/L-System_Granular_Pitch` — `Axiom` = `G` plus five rewrite rules
      (`Rule_G` = `GSUN`, `Rule_S` = `N`, …). An L-system grammar over a small alphabet.
- [ ] `Time & Granular/L-Logic_Symbolic_Granular_Recomposition` — `Proposition` = `psi, phi, theta`
- [ ] `Analysis/Correlation-Based Pitch Class Extraction` — `Target_note_name`. A note name,
      so this should become a **`Choice`** (C, C♯, D …), not a text field at all.

**Security note for the formula field:** `Custom_formula` is interpolated into a Praat
`Formula...` call. Praat's formula language can read and write files
(`fileReadable`, `writeFile`). A free-text formula field is arbitrary-code-adjacent. It is
the *user's own* machine and their own typed input, so this is not a sandbox escape — but
it should be a deliberate decision, not something that arrives by accident.

### 3d. File and folder paths — the picker case `[ ]`

- [ ] `Analysis/SPEAR_Par-Text-Frame_Format_Parser_for_Praat` — `File_path`, a **`.txt`** file.
      Default is a hardcoded Windows path (`C:/Users/User/Desktop/sounds/Cello.txt`) — note
      this script escaped the `hardcoded_path` exclusion because that detector only matches
      `"[A-Za-z]:[\\/]` at the *start of a string literal*, and here it is a form default.
- [ ] `AI & Adaptive/KL_Divergence_Corpus_Resynthesis` — `Corpus_A_folder`, `Corpus_B_folder`
- [ ] `Analysis/Batch_Channel_Format_Exporter` — `Output_folder` (empty default)
- [ ] `Spatial & Surround/22_2_Stem_Renderer` — `Hrir_folder` (`Kemar_HRIR/`)
- [ ] `Spatial & Surround/Higher-Order_Ambisonic_Encoder` — `Wav_folder` (empty default)
- [ ] `Time & Granular/Sound_atom_composer` — `Folder` (empty default)
- [ ] `AI & Adaptive/Bayesian_Drone_Weaver` — `Folder` (moved here from 2e)
- [ ] `AI & Adaptive/Gesture-Based_Hard_Quantization` — `Folder_path`, plus a
      `Reference_filename` (3e-style label) and `Voice_levels_dB` (3a number list)

**The file case works almost today.** `ParamKind::FilePath { extension }` + the `b` picker
already do it; `open_cdp_file_picker`'s extension match currently has a deliberate
fail-loud fallback (`_ => &["wav"]`) that needs a real arm for `txt`.

**The folder case is new.** `FilePanel` picks *files*; `EntryKind::{Parent, Dir, File}`
already exists and Enter navigates into a directory, so what is missing is a "choose the
directory I am standing in" action and a `ParamKind::FolderPath`. Contained work, entirely
inside existing widgets.

**QUESTION (Q4):** three of these six (`Batch_Channel_Format_Exporter` Output_folder,
`22_2_Stem_Renderer` Hrir_folder, `Higher-Order_Ambisonic_Encoder` Wav_folder) name an
**output** folder or a folder of external assets the app does not manage. Do these belong
in a waveform editor at all, or are they the same call as `ts oscil` ("takes no input
sound, doesn't belong here") from the CDP work?

### 3e. Output-name labels — free text, low stakes `[ ]`

- [ ] `Spatial & Surround/Random_DurationTier_Multichannel_Generator` — `Name_prefix`
      (`DurRand_`), `Output_stem` (`dur8`). The one group the converter's "they are labels"
      comment describes correctly. A plain text field, or auto-filled from the buffer name.

---

## 3f. Verification of the 2026-08-03 batch

Full `TUI_WAVE_PRAAT_SMOKE=1` sweep after all three pieces landed: **372 ran, 17 failed**
(was 350 ran / 15 failed before this pass). Of the 22 processes added:

- **21 run clean**, including all four previously-GUI-blocked entries and all seven recovered
  from the key collision.
- `Mix_Multi-Channel_to_Stereo` refuses the fixture on its merits — *"Selected Sound has only
  1 channel(s)"* — which is correct; it needs a multichannel input, like the several
  "must be stereo" refusals already in that sweep.

Re-run alone, with nothing else on the machine: **372 ran, 16 failed**, resolving both of the
loose ends from the first sweep.

- `grisey_spectral_becoming_engine` was a **load artifact**, not a regression: it hit the
  sweep's 60s per-script timeout only on the run that had `cargo test` going alongside it, and
  passes on a clean machine. Worth remembering that this sweep is sensitive to load — run it
  on its own before reading anything into a timeout.
- `vector_chain_live_2_random` (*"Unknown value 'Full harmonic series' for option menu
  'Shimmer_intervals'"*) is **an upstream bug in the script, and it is intermittent** — nothing
  this app did caused or fixed it. It failed, then passed twice, then failed again, which is
  what made it look like a fix landing. Tracked down properly on the fourth run:

  `Vector Chain/Live_2_Random.praat:226` picks one of three shimmer settings with
  `randomInteger(1, 3)` and the third is the literal `"Full harmonic series"`. Its callee,
  `AI & Adaptive/Neural_Ambient_Drone_Designer.praat`, **renamed that option to "Extended
  interval set"** and says so in its own changelog comment (line 47). So the chain fails on
  roughly one run in three, whenever the die lands on 3.

  Upstream already fixed this **in the sibling and missed this file**:
  `Vector Chain/Live_1_Random.praat:129` carries the corrected string with a comment naming the
  rename. The one-word fix in `Live_2_Random.praat` is `"Extended interval set"` — worth
  reporting upstream rather than patching a submodule.

  Lesson for reading this sweep: several of these scripts randomise their own parameters every
  run, so a single sweep is not a stable signal. Diff two before concluding anything, and
  suspect the script before suspecting the app.

## 3g. 3b / 3c / 3d / 3e — DONE 2026-08-03

383 → 397 processes. **`unparseable_form` is now empty.**

- **`ParamKind::Text`** (3c, 3e) — 20 params over 11 entries. Everything left after the
  number-list and folder detectors have had their go: L-system rewrite rules, a logical
  proposition, a note name, output prefixes, and one Praat **formula**
  (`Chaotic_Function_Generator`), whose description says plainly that the text is evaluated.
- **`ParamKind::FolderPath`** (3d) — with folder mode in the existing `FilePanel`
  (an empty extension list already means "directories only"). **Enter navigates, `u` uses the
  directory currently open**, and the hint row says so in folder mode. Splitting the two is
  forced: a picker that committed on Enter could only ever return a directory one level below
  wherever it opened. Apply is blocked until a folder is chosen.
- **`ParamKind::FilePath` reused** for `SPEAR`'s `.txt` — its default was a hardcoded Windows
  path (`C:/Users/User/Desktop/sounds/Cello.txt`), which is exactly the value a picker replaces.
- **key=value expansion** (3b) needed **no per-script table**: the scripts read these with
  `extractNumber(field$, "key=")`, which *searches* for the key rather than counting positions,
  so order and spacing carry no meaning — and the default itself is the schema. Detection
  requires every token to be `key=<number>`, which rejects `sin(1/x)` and `psi, phi, theta`.
  11 numbers over 2 scripts collapse back into 3 arguments at plan time. Integer-ness is
  deliberately **not** inferred per key, unlike number lists: `start_y=0.0` is a coordinate
  that wants fractions, and one whole default says nothing about the field.

**`Bayesian_Drone_Weaver` ships** (user request) via a `GENERATORS` allowlist past the
`not_a_sound_process` detector — it genuinely never reads the selection, building a drone from a
clip folder instead. Verified by running it: ends with `selectObject: final_sound` after removing
every clip it read, leaving exactly one Sound object, so the driver cannot pick up the wrong one.
Its trailing unconditional `Play` — the hazard that costs 32 other scripts real time — returns
immediately, whole run 5.6s.

**Folder-taking processes open a NEW BUFFER** rather than splicing (user report). Extended
`praat_opens_new_buffer`, which already did this for the Generative group, with "takes a
`FolderPath` param": the material is that folder, not the selection, so the result's length has
no more to do with the selection than a generator's — and splicing destroys the audio it was
launched from to make room for something unrelated. Derived from the parameter rather than
listed per entry, so a future folder process is covered automatically. Covers
`Bayesian_Drone_Weaver`, `Gesture-Based_Hard_Quantization`, `KL_Divergence_Corpus_Resynthesis`,
`Sound_atom_composer`.

**Two bugs the real-binary sweep caught that no unit test could:**

- `ParamKind::FilePath` had no arm in `argument_for`, so `SPEAR` could not plan at all
  ("has no Praat equivalent"). Nothing else in the catalog pairs a `FilePath` param with the
  Praat backend, so only an end-to-end run reached it.
- The sweep drives every entry at its **defaults**, and a `FolderPath` has none — so the three
  folder scripts fell into `chooseFolder$` and **segfaulted Praat**, reported as an unexplained
  non-zero exit. The sweep now seeds a real temp folder of six WAVs, which both stops the crash
  and is the only way those processes get covered at all.

Deliberately **out of scope**, per the Q4 decision, now listed with reasons in the generated
report rather than dropped silently: `Batch_Channel_Format_Exporter` (writes a folder
elsewhere), `22_2_Stem_Renderer` (needs an external HRIR library), `Higher-Order_Ambisonic_
Encoder` (reads a folder of B-format WAVs and writes another).

## 4. Proposed order of work

1. [ ] Comment/string-aware scanning in the converter + drop `\bdemo\s` → unblocks 2a (5 scripts).
2. [ ] Verify those 5 actually run end-to-end; add to the Praat smoke test.
3. [ ] "Omit these params" and "exclude these choice options" converter mechanisms →
       unblocks 2b (3 scripts) and 2d (Advanced_Stereo_Panner) and 2c's Polyphonic_Improviser.
4. [ ] `ParamKind::Text` + editor → unblocks 3c and 3e (6 scripts).
5. [ ] `ParamKind::NumberList` → unblocks 3a (11 scripts, the biggest single win).
6. [ ] `ParamKind::FolderPath` + folder mode in `FilePanel`; widen the `FilePath` extension
       arm → unblocks 3d (6 scripts).
7. [ ] Decide on 3b (key=value expansion) and 2c (pause hoisting) — the two that need a
       real design, and the two the QUESTIONS above are about.

Rough count if all of this lands: **~30 of the 53 scripts** in these two categories.

---

## 4b. Decisions taken (2026-08-03)

Answers to the questions below, so a later session does not re-litigate them.

- **Scope of the first pass:** the cheap wins (section 4 steps 1-3) **plus**
  `ParamKind::NumberList` (step 5). ~20 scripts. Everything else follows after.
- **Q3 / key=value (3b):** *expand into per-key `Number` params.* Each key becomes a
  labelled slider with a real range; the converter reassembles the `k=v k=v` string at plan
  time. Needs a bespoke key table per script — 5 fields across 2 scripts, which is small
  enough to be worth the better dialog.
- **Q4 / folder scripts (3d):** ship **only the ones that read audio in** — a folder of
  sounds that feeds what you are editing (`Bayesian_Drone_Weaver`,
  `Gesture-Based_Hard_Quantization`, `Sound_atom_composer`, `KL_Divergence_Corpus_Resynthesis`).
  **Drop** the three whose job is writing files elsewhere or reading external asset
  libraries: `Batch_Channel_Format_Exporter` (`Output_folder`), `22_2_Stem_Renderer`
  (`Hrir_folder`), `Higher-Order_Ambisonic_Encoder` (`Wav_folder`). Same call as `ts oscil`
  in the CDP work — a process whose output does not come back into the editor does not
  belong in it.
- **Q5 / formula field (3c):** ship `Chaotic_Function_Generator`, with the param description
  saying plainly that the text is evaluated as a Praat formula.
- **Q1 / advanced-settings toggles (2b):** omit the toggle; accept the script's own defaults
  for the advanced params. Revisit only if pause hoisting gets built for 2c anyway.

- **Q2 / pause hoisting (2c):** **yes, build it — next pass.** `Sidechain_Feedback_VCA` and
  `Universal Convolution Generator` are user-flagged as very important; see the banner at the
  top of this file for what the scaffolding involves. `Polyphonic_Improviser`'s "Custom"
  option comes back for free once it exists.

Still open: **Q6** (a per-script override allowlist that survives converter regeneration).

## 5. Open questions, collected

- **Q1** — 2b: omit the advanced-settings toggle and accept script defaults, or hoist the
  pause block's fields into the catalog?
- **Q2** — 2c: build pause hoisting (needs the script copied to the temp dir and
  `runScript:` repointed) for 3 scripts, or leave them excluded with a sharper reason?
- **Q3** — 3b: expand `key=value` strings into per-key Number params (bespoke table per
  script), or accept a free-text field?
- **Q4** — 3d: do the three external-asset/output-folder scripts belong in this app at all?
- **Q5** — 3c: is a free-text Praat **formula** field (`Chaotic_Function_Generator`)
  something to ship, given Praat formulas can read and write files?
- **Q6** — general: `docs/praat-excluded-scripts.md` is generated and says "do not
  hand-edit". Should the converter learn a per-script **allowlist with a reason** (the way
  `cdp::runner::KNOWN_FIXTURE_FAILURES` works), so overrides survive regeneration?

---

## 6. ✅ DONE 2026-08-03 — `install.sh` at the repo root, and the Python venv

`install.sh` ships. macOS (Homebrew) and Linux (pacman/apt/dnf/zypper/apk), with `--dry-run`,
`--yes`, `--no-python`, `--no-praat`.

**The Python side runs in an app-owned venv**, which is what makes this safe to ship:
`~/.config/tui-wave/praat/pyenv`. The `py` scripts resolve their interpreter as a bare
`python3` from `PATH`, and `praat::runner` puts that venv's `bin` at the **front** of the Praat
child's `PATH` — so nothing is installed system-wide, no script is patched, and PEP 668 never
comes into it. Proved both directions before building on it: with only the venv on `PATH` a
`py` process runs; with the venv absent and `~/.local` hidden the same process fails.

`python_venv_bin` returns `None` when the directory is missing, and the runner then leaves
`PATH` alone — someone who already has numpy/scipy/soundfile on their system interpreter is not
forced into a venv to keep working.

Three safety properties the script is written around, each learned here rather than assumed:

- **Never silently sudo.** `confirm` returns *no* in a non-interactive shell unless `--yes` was
  passed, so piping this into `sh` cannot escalate.
- **`--dry-run` is honest, not approximate** — every mutating action goes through one `run`
  helper, so there is no path that changes something while claiming not to.
- **CDP is explicitly not installed.** Its ~250 binaries are a separate licensed download; the
  script says so rather than pretending, and the app already has a configured-directory setting.

Original plan follows, kept for the reasoning.

Wanted: `install.sh` in the repo root that installs every dependency, builds from source and
installs `tui-wave`, working on **both macOS and Linux**.

What it has to cover, from what this project actually needs today:

- **Rust toolchain** — `rustup` if `cargo` is absent.
- **Build-time system libs** — ALSA dev headers on Linux (`cpal`), and whatever `flacenc` /
  `mp3lame-encoder` want. macOS gets CoreAudio for free.
- **Praat** — packaged on Arch (`praat`), Debian/Ubuntu (`praat`) and Homebrew (`brew install
  praat`). The app finds it on `PATH` (`DEFAULT_PRAAT_BIN`), so no configuration is needed when
  it is installed normally.
- **Python + numpy/scipy/soundfile** — required *only* by the `py` process group, so the script
  should offer it rather than force it. Note the trap hit on 2026-08-03: Arch marks the system
  Python externally-managed (PEP 668), so `pip install` fails outright; `pip install --user
  --break-system-packages` works and stays inside `~/.local`, and `pacman -S python-scipy` is
  the distro-native route. macOS/Homebrew has no such restriction.
- **CDP** — NOT installable by script. The binaries are a separate download the user places
  themselves, and the app already has a configured-directory setting for it. The script should
  say so rather than pretend.
- **The submodule** — `git submodule update --init` for `third_party/praat-audiotools`, without
  which the whole Praat catalog is inert.
- **Install target** — `cargo install --path .`, or hand off to `packaging/release.sh` (which
  already builds AppImage/deb/pkg.tar.zst and is Linux-only).

Two things to decide before writing it: whether it installs *system* packages (needs `sudo`, so
it must ask first and say exactly what it will run) and whether the Python extras are opt-in or
prompted. Both are user-facing choices, not implementation details.
