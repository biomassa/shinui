# Notes for src/model/cdp/

This file loads when Claude works under `src/model/cdp/`. The root CLAUDE.md has the project-wide rules.

## ExtProcess chains: branches, native combiners, and the envelope bank

### The model (`model/cdp/chain.rs`)

A chain is a tree. `ChainStep.branches: Vec<Branch>` nests. Nodes are addressed by paths that
alternate `PathSeg::Step` and `PathSeg::Branch` (`steps_at`/`step_at`/`branch_at`). The accessors
return `None` for a path that breaks the alternation, so a malformed path finds nothing instead of
the wrong node. The runner walks the tree post-order as a stack of `ChainRunFrame`s: every branch is
produced before the step it feeds. `MAX_SPLIT_DEPTH` (2) limits nesting, because more levels of
columns cannot be drawn.

`BranchSource` says where a branch starts:

- **`Tap`**: a copy of the signal that arrives at the owning step. This is why there is no split
  node. Every leg of a combiner taps the same point, so an empty leg is the dry signal and a leg
  with steps is a processed one.
- **`Buffer`**: a separately picked open document. The pick is in the editor's `buffer_picks` and
  is never written to a preset.
- **`From(Path)`**: the finished output of an earlier step or branch. This makes the chain a DAG.
  Without it, the second input of `combine`/`morph` could only be a file or a new sub-chain, so a
  result already computed had to be computed again to be used twice. `outputs_available_to` is the
  single definition of what can be named. It walks the chain in the runner's order and collects
  what is finished when the target starts, so the editor offers the same set the runner can supply.
  Only finished outputs can be named, so a cycle cannot be expressed. `CdpChainRun.finished_outputs`
  memoizes them, so a reused output is computed once.

`buffer_picks` is keyed by **branch** path, not step path, because the document that feeds a branch
is a property of that branch's source.

Three properties come from the process and are never stored: `branch_arity` (the maximum),
`branch_arity_min` (what must exist before the step can run), and `consumes_running_buffer` (false
only for a native combiner). A dual-input CDP process reads input 0 from the running buffer and
takes exactly one branch as input 1. That branch always exists, even when empty, because the second
infile is mandatory and the `buffer_picks` entry is attached to it.

`ChainOutput` is `Splice` (replaces the selection, one undo step) or `NewBuffer`.

**Generators and multi-input steps (2026-10-19).** `process_is_chainable` accepts `IoKind::None`
and `IoKind::VariadicWav` by name (`Photo`, `Curve`, `WavGlob`, `GroupedWav` stay out).
- A **generator** (`ProcessDef::generates`) ignores the audio reaching it and its sound becomes
  the running audio. `submit_current_chain_stage` hands it no input (empty `inputs`/`input_specs`
  for CDP, no input for Praat); a branch whose *first* step is a generator is seeded with
  silence, so it needs no buffer pick (`first_missing_buffer_pick` agrees). It takes no
  branches and no envelope reference (`ChainError::EnvelopeOnGenerator`: a bank curve is
  stretched over the incoming audio's length, which a generator does not use). The editor draws a
  non-selectable `DisplayRow::GeneratorNote` under it.
- A **multi-input step** (`VariadicWav`, e.g. Stereo Mixer) takes the running audio as input 1
  and one branch per further input. `branch_arity` is the process's input ceiling minus one,
  capped at `MAX_VARIADIC_BRANCHES` (7); a mandatory branch starts as a `Tap`. It is laid out
  like a dual-input step (rows, not columns: `chain_step_is_combiner` is still native-only), with
  a `ChainEditorRow::AddInput(step path)` row until the step is full. Every extra input is
  brought to the running audio's rate first (`chain_audio_at_rate`), since a job carries one rate.
- **Where the result goes** (`finish_chain_run`): a new buffer, never a splice, when the chain
  has a generator on its spine, when the final rate differs from the document's (it keeps its
  own rate; this used to be refused), or when no document is open. A chain whose first step is a
  generator runs with nothing open (`run_cdp_chain`, `doc_index = usize::MAX`).
- In a chain the params dialog offers no document picker for a variadic step
  (`cdp_fields_for`): its inputs are branches.

**The Vector Chain translator** (`scripts/explicate_vector_chains.py`) reads scripts through the
converter's own model (`convert_praat_audiotools.collect()` + `finalize()`), so `form:` spelling,
locked toggles, hoisted rows and `_2` key suffixes are seen as the catalog sees them. A stage's
inputs come from the chain's `selectObject:`/`plusObject:` lines; a stage reading several sounds
makes the generators that feed it branches. A chain where every stage reads one sound is taken as
a plain sequence, as it always was (the `Live_*` and `Composition_*` chains are really parallel,
and their presets exist). `--no-report` skips the committed report; `chain_preset::
translated_vector_chains` runs it in tests.

`pending_inputs` belongs to `ChainRunFrame`, not to the run. When it was on the run, every backend's
submit path cleared it. That was correct only while a step had at most one parallel input. A
combiner with steps in both branches looped forever.

### Native combiners (`model/cdp/native.rs`)

`Backend::Native` is the fourth backend. Like Airwindows it is compiled in, and it renders inline
instead of on a worker. It is the only backend whose processes take every input from a branch
instead of transforming one signal. A new backend needs both halves, `submit_current_chain_stage`
and completion. The 2.8.0 Airwindows chain bug was a missing submit branch.

- **Mixer**: gain per leg (default -6 dB) and invert, `dsp::tanh_limit` on the summed legs, ceiling
  default -0.1 dB. `MIX_LIMIT_PARAM`/`MIX_CEILING_PARAM` are indices 0 and 1, so the per-leg
  parameters are one contiguous run after them, and the editor renders only the legs that exist.
- **Crossfade**: equal-power, so two uncorrelated legs do not dip ~3 dB in the middle.

Leg gains and the crossfade blend are `automatable`. The ceiling is not, because it is a bound and
not a signal. `MAX_MIX_LEGS` is 2. It is a maximum and not a variadic node, because
`ProcessDef.params` is a fixed list and every `ParamValue` vec has the same indices as it.

Legs are reconciled in one place: padded to the longest, widened to the widest channel count
without the fill-from-channel-0 of `insert_range`. The caller reconciles sample rates:
`submit_native_chain_step` resamples every leg to the rate of leg A, because the resampler is in
`commands::resample`.

**Spectral runs share one analysis.** A run of adjacent single-input spectral steps is planned as
one job with one `pvoc anal`/`pvoc synth` pair around all of them (`ana_run_length` →
`plan_ana_chain`). Without this, each step resynthesizes and the next analyzes again. The run stops
at a step whose own output a `BranchSource::From` reads, because a merged job gives one result and
the output of an intermediate step does not exist (`chain_run_length_limit`).

**A dual-input spectral step is not merged with the steps after it. This was measured.** Merging
past one step was built and reverted. The round trip is transparent (a synth/anal pair nulls at
-95.8 dB), but merging changed the *result* a lot: on `[combine mean, blur avrg]`, correlation with
the un-blurred combine fell from 0.94 to 0.52. The output of a dual-input process holds averaged
amplitudes and frequencies of two sounds, not an analysis of a real signal. Resynthesis turns it
into something the next spectral process reads normally. Read the doc comment of `plan_dual_ana`
for the full numbers before you try this again.

### The envelope bank

A parameter envelope is drawn in absolute seconds against the live selection, and nothing recorded
the duration it was drawn against. In a chain, the timing was wrong: saved against 10s and run
against 3s, the automation ran past the end; against 30s it finished in the first third; and when
you opened the step again, the curve was drawn on the wrong axis.

So a chain step cannot hold a raw `ParamValue::Breakpoints`; `CdpChain::validate` rejects it. It
holds a `ParamValue::EnvelopeRef` into `CdpChain.bank`, where curves are normalized 0-1 on both axes
(`model/cdp/envelope_bank.rs`). Y is normalized because one shape must serve parameters with
different units. X is normalized because steps in a chain have different durations: a time-stretch
or a reverb tail changes it, so "3.0s" is a different place at step 2 than at step 7.

- `cdp_chain_commit_step` normalizes on the way in, against the `time_max` captured when the step's
  editor opened.
- `open_cdp_chain_step_params` projects back onto the current selection.
- `resolve_step_envelopes` projects again at run time against the real input duration of each frame.
- `pipeline::plan_args` refuses an unresolved reference.
- `step_edit_envelope_names` makes editing a step again update the curve it already owns, instead
  of adding near-duplicates.

Single-process presets do not use the bank. They are loaded into a dialog the user is looking at,
and changing their meaning would change saved work.

### The editor

It uses the full terminal, not a popup, because a chain's parameters do not fit in a box sized for
titles.

**Layout.** The branches of a step are laid out as columns (`chain_layout` → `ChainCell`/`ChainBox`),
boxed and aligned to the bottom. Rows and their positions come from one walk, because the click
handler indexes `dialog_row_rects` by display-row position. A second walk that disagreed by one row
would send every later click to the wrong row. One `scroll_top` covers the whole 2-D space. Columns
are never narrower than `CHAIN_MIN_COL_WIDTH` (34); past that the view scrolls horizontally.
`chain_indent` is the single definition of the indent scheme (`ChainIndent::Step` or `Detail` at a
given depth). Every row kind must use it, or the tree looks like a flat list.

Every framed box ends with its own `+ Add step`, which inserts at that boundary, not at the end of
the list (`ChainEditorRow::AddStep { path, index }` → `ChainEditTarget::Insert`). With one add row per
list at the end, a list whose first step was a combiner had no add row above it, and you could not
reach the head of the chain. Inserting moves every later sibling, so the commit path remaps both
things addressed by path: `buffer_picks` and `BranchSource::From`
(`chain::shift_branch_sources_for_insert`).

**Only a native combiner is drawn as a split.** Its legs become columns under a `SPLIT into N`
marker, and the combiner collects them in a `JOIN` box below. A dual-input CDP process reads input 0
from the running buffer, so nothing splits. It is laid out as an ordinary step, and its branch is a
row of that step: `← 2nd input: ...` above the parameters, with any sub-chain on that input nested
under it (`layout_chain_step_rows`, `chain_step_is_combiner`). It used to get the split/join layout,
which showed an operation that did not happen and read `SPLIT into 1` (user report).

A combiner lists its legs above its parameters. Every other step lists parameters first. "Leg A
gain" above its leg reads backwards, and putting an ordinary step's settings under a five-step
side-chain would be worse.

**Parameters are rows.** Each has the same `param_slider` as the params dialog, so a value is the
same fraction of its range in both places. Toggles and choices cycle in place. Typing a digit starts
an inline edit (`param_edit`). A value with a sub-editor shows a one-line summary and opens on Enter,
so no editor is implemented twice. Cycling the Internal Preset row of a Praat process fills that
step's other values immediately, as in the params dialog (`adjust_chain_param` mirrors
`apply_script_preset`). There is no folding; every step shows all of its parameters.

**Keys.**
- Up/Down move by row, PgUp/PgDn by a screen, Home/End to the ends.
- Tab/Shift+Tab move between processes and add-step rows and skip the parameters.
- Left/Right adjust the focused value. When a parameter has a curve, they walk the envelope bank.
- Shift+Up/Down reorder a step.
- Shift+Left/Right move between sibling columns. Shift+Right with no further column enters the
  bank; Shift+Left leaves it.
- Enter opens or runs the selected row. `Del` deletes it.
- `s` saves a named chain. `Ctrl+R` recalls the last chain that ran. This is the same key as "recall
  last process" in the process browser, so one key means "bring back what I ran last" everywhere.
- `e` attaches or re-points an envelope, `E` draws it, `i` inverts it, `Ctrl+E` goes to the bank.
- `p` previews up to the selected step when on a step or parameter row, and the whole chain on any
  other row. `a` previews the whole chain from any row.
- `g` opens the block diagram (`ui/chain_diagram.rs`, `ChainEditorState.diagram`).
- Esc closes.

**The block diagram.** A pure layout (`chain_diagram::layout`) turns the chain into boxes, line
cells and tags; `render_chain_diagram` draws it over the editor, modal like the envelope editor.
Left to right; each step's inputs are *lanes* stacked under it, joined in a column before its box
(the running audio is the top lane, except for a native combiner, whose first leg is). Line cells
store side bits and the glyph is derived at draw time, so junctions need no special cases; boxes
draw over lines, so a routed `From` line passes *behind* a box. A generator gets no running-audio
lane, and audio that reaches one ends at a `╳`. The cursor moves with
`nearest_in_direction`: a box in line (rows overlapping for Left/Right) wins, else the nearest off
to the side. The view scroll is two `Cell`s the renderer updates to keep the selected box in
sight. Click targets are one per box in layout order, so the click handler recomputes the same
layout to map a row to a path. `g` in the hints bar is clickable (`HintAction::OpenDiagram`, only
in the chain editor).

**The bank pane.** A fixed `CHAIN_BANK_PANE_WIDTH` (34) column on the right. It is not shown when
the terminal is narrower than three times that (the `dest_picker::split` rule). Each envelope takes
two rows of braille curve (8 dot-rows, drawn as a joined line), then the names of the parameters it
drives, wrapped over as many rows as needed, then a gap. So row positions are accumulated, not
multiplied. It shows names, not a count: "3 parameters" says a shape is shared but not with what.
The name column is padded so both curve rows start at the same column and a selected envelope
highlights as one rectangle.

Under `ChainFocus::Bank`: Up/Down select (wrapping), `n` makes a curve, `d` duplicates one, `Del`
removes one, Enter or `E` opens it for drawing (`w` changes the audio behind it), and `a` opens the
assign picker. The picker lists every envelope-capable parameter in the chain, grouped under its
process, and the headings cannot be selected. Esc or Left returns to the steps. You can enter the
pane when it is empty, because that is when you want to add to it.

Drawing a bank curve reuses the parameter-envelope editor: `CdpEnvelopeTarget::BankEnvelope`, with
fixed 0-1 bounds on both axes. It is held on `ChainEditorState.envelope`, not on
`Dialog::CdpParams`, because a bank curve has no `CdpField`.

It draws over real audio like any other envelope. It has no parameter to get a selection from, so
it has its own `backgrounds` list (`App::envelope_backgrounds`): first the chain's own input, then the
file that feeds any branch holding a parameter this curve drives. `w` cycles them, and the title
names the one shown. This is the audio that arrives at the *chain*, not at the step. The real input
of a late step is known only after the earlier steps run.

**Attaching and sharing.** `e` on a constant points the parameter at the first shape in the bank.
Cycling walks the other shapes, then one more slot that *makes* a new curve. That is how a parameter
gets its own shape when the bank is not empty. The slot is not offered while the parameter is on a
curve it made and nothing has been drawn on it. Such an unused curve is removed when the parameter
leaves it. So holding the key cannot fill the bank with identical flat lines.

**Mouse.** Every row is clickable, wired together with the keymap as the project rule requires.
`chain_slider_columns` records track geometry from the same helpers the renderer uses (as with
`CdpSliderGeometry`), so a clipped or missing track is never clickable. A click in a track sets the
value and starts a drag. Action rows activate on a single click; step and parameter rows on a
double click. The wheel scrolls the list and the bank. Clicking a bank row moves focus there.

**Preview.** `ChainEditorState.previewed` holds the chain that a running preview was rendered from,
so any parameter edit invalidates it through `preview_still_current`. This is the rule the params
dialog uses through `CdpPreview.values`, extended to inline editing.

## Processes that read nothing (`IoKind::None`): synthesis with no buffer open

A process that *creates* audio instead of transforming it must work with **nothing loaded**.
`input = "none"` is the single declaration for this:
- `praat_input_count` gives it no input file,
- the runner writes no temp WAV,
- the submit path in `App::cdp_run` uses an empty placeholder `Document` for the fields it would read
  from a real one (a sample rate, a cursor).

Together with `App::praat_opens_new_buffer`, which sends all output of the Praat `Generative` group to
a new buffer, synthesis works like Record: new material, not an edit of whatever is open.

CDP's `SYNTH` group (`clicknew`, `impulse`, `multiosc`, `synfilt`, `synspline`, `synth`; 13
processes) always declared this. The Praat side did not, and that was a **catalog** bug, not an
engine bug. `convert_praat_audiotools.py` derives `input` by *omission*:
`proc.input_kind or ("dual_wav" if proc.inputs == 2 else "wav")`. So 46 generators that declared
nothing became `wav` and required an unrelated file to be open. With nothing open, the submit path
found no active document and **returned without a message** (user report, 2026-08-09, for Formant
Synthesis, whose header says "Run this script (no input sound required)").

`ZERO_INPUT_DIR` is the fix. It is a **directory rule**, not a per-script allowlist like
`PHOTO_INPUTS`: the `Generative & Synthesis/` folder is the claim, upstream adds generators to it
often, and a new one should work without being listed. The opposite mistake, a transforming script
in that folder that silently ignores its input, is handled by `ZERO_INPUT_EXCEPTIONS`. Every script
in the folder was read before this shipped: 47 of the 50 non-photo scripts reference no input at all.
The two exceptions:
- `Pulsar_Synthesis_Engine` requires one Sound (it is the convolution kernel for every grain) and
  calls `exitScript` without it.
- `Waveguide_Klangmaschine` reads one only when its `use_selected_sound` toggle is on. It stays `wav`
  so the app passes the Sound that toggle asks for.

The table is part of the converter's staleness check. A stale entry is the dangerous case: a renamed
exception stops matching, the directory rule says the script reads nothing, and a process that needs
a Sound runs without one instead of failing.

The four image sonifiers are in the same folder and are checked first, because `photo` is not
"reads nothing": they *do* take an input, and the driver must select it before the run.

**The silent return was the other half of the bug.** `cdp_params_blocker` now shows "no buffer open
— this process reads audio" when the dialog opens and dims Preview/Apply, the same as for a missing
photo or a missing DISTMORE marklist. The condition belongs to the *session*, not to a field, so
nothing in the dialog looks wrong. It is checked before every other blocker: with nothing open there
is no selection to check channels of and no document with marks.

## CDP process grouping (`model/cdp/group.rs`)

The Groups column of the CDP browser uses **CDP's own grouping**, from its two index pages:
`cgroundx.htm` (time domain) and `cspecndx.htm` (spectral). A group heading here (`DISTORT`, `BLUR`,
`FOCUS`, `REPITCH`, …) is the same as in CDP's documentation and GUI, so you can find a process from
CDP material without translation.

The group is **derived from `bin`** and never stored per entry. `catalog.toml` is generated and says
"do not hand-edit", so a per-process group column would be overwritten by the next converter run.
`group.rs` has the curated `bin → group` table. The mapping is not purely mechanical: CDP documents
smaller programs like `distmore`/`scramble`/`quirk` *inside* the DISTORT page instead of under their
own headings. It also has tests that every catalog process resolves and every listed group is
non-empty. `fractal` is the one binary whose group depends on the domain (`fractal wave` → DISTORT,
`fractal spectrum` → SPECNU).

This replaced a hand-made semantic taxonomy (`ProcessDef.subcategory`: `distort`, `texture`,
`filter`, …). That was easier for a newcomer, but it disagreed with all CDP documentation and was
very unbalanced (`texture` had 82 of 407 processes; `amplitude` and `channels` had one each).
`subcategory` is still on `ProcessDef` and still filled, but navigation does not use it.

Navigation is **domain first, in two columns**: a Domain column (`CdpDomainRow`: `All`, `Recent`,
`Time-domain`, `Spectral`) and a Groups column (`CdpGroupChoice`) with the CDP groups of that domain.
`All` is first, so picking a domain shows the whole domain instead of the first group. `All` and
`Recent` have no groups, so their Groups column is empty. Two columns make the lists fit: 26 groups
in one column plus All/Recent would need 28 rows, and `CDP_BROWSER_LIST_ROWS` is 24. These columns
never scroll, so a row index means the same thing in every column.

Column widths are the longest label plus a space on each side: `CDP_DOMAIN_COL_WIDTH` 13
(`Time-domain`), `CDP_GROUP_COL_WIDTH` 15 (14 for `MULTICHANNEL`, plus one for the vertical divider
that `Block::borders(Borders::LEFT)` draws *inside* the `Rect`). The Description column takes the
rest through its `Constraint::Min`. `handle_dialog_row_click` hit-tests `x_in_row` against the same
constants, in the same left-to-right order, so a click matches the render.

Focus (`CdpBrowserColumn`) moves with Tab/Shift+Tab (wrapping) and Left/Right (stopping at the ends).
It **skips the Groups column when it is empty**: focus on a column with no rows shows no highlight
and Up/Down do nothing, which looks like the dialog is frozen (user report). Changing to a domain
without groups while Groups has focus moves focus off it for the same reason. A domain change also
resets the group to `All`: group *indices* mean different things per domain (index 3 is FILTER in
Time and FORMANTS in Spectral), so keeping one would select an unrelated filter. A group with no
visible entries is not listed: all 17 time-domain `REPITCH` processes are curve-only, so that group
is absent.

## Per-channel lanes run in parallel (`pipeline::independent_lanes`)

A mono-only process on an N-channel selection is planned as N lanes (one `in_cK.wav` → `out_cK.wav`
chain per channel; three steps each for a spectral process). The runner used to run every step in
order on one core. Now `independent_lanes` splits a plan into groups of steps that share no files,
and `cdp::runner` runs the groups on worker threads (`model::par::worker_count`), each group in
order. Lanes are found from the files, not tagged by each planner: step `j` joins step `i` when an
argument of one *contains* the other's output name, or both write the same file. A false match only
joins two lanes. Jobs where the runner works between steps always run in order: deferred
window-count params, matrix gain calibration, and glob outputs.

The risk is a CDP program that writes a fixed-name scratch file into its working directory, which two
lanes would share. `parallel_lanes_match_running_in_order` (gated by `TUI_WAVE_CDP_SMOKE=1`) runs
every plain single-input process that splits on a stereo selection in order twice and in parallel
once, and requires matching output (or, for a random process, success).
