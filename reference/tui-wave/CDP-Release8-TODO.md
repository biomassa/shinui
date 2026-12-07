# CDP Release 8 — New Additions: audit & TODO

Source: `Release8-NewAdditions.pdf` (CDP's own list of ~70 new processes in its 2023
Release 8). Checked against `src/model/cdp/catalog.toml` + `catalog_extra.toml` (what's
actually exposed in this app's CDP browser) and the real binaries under `cdp/` (what's
actually installed in this environment).

`catalog_extra.toml` already carries dated comments from prior sessions documenting real
CDP binary bugs and app-side gaps found while extending the catalog — those are called out
below rather than re-investigated. `CDP-Ext-Plan.md`/`handoff.md`, referenced by some of
those comments, no longer exist in this checkout (untracked scratch files, not committed —
see git history) so don't expect to find them.

## Already implemented, no action needed

Verified present in the catalog and matching the PDF's description: `waveform` (make),
`flatten`, `spike`, `tremenv`, `dvdwind`, `bounce`, `envspeak` (4 modes), `hover2`, `motor`
(3 modes), `repeater` (3 modes), `rotor` (3 modes), `sorter` (4 modes), `stutter`, `phasor`,
`tostereo`, `verges`, `brownian`, `cascade`, `caltrain`, `specfold`, `fractal wave` +
`fractal spectrum` (covers both FRACTAL WAVE and FRACTAL SPECTRUM), `spectstr`, `clicknew`,
`impulse`, `multiosc`, `synfilt`, `synspline`, `clip`, `distcut`, `distmark`, `distortt`,
`distrep`, `distshift`, `quirk`, `scramble`, `splinter`, `chirikov`.

**Shipped 2026-07-26** (batch 1 — see `catalog_extra.toml`'s "CDP Release 8 gap-list, batch
1" section, all verified against the real binary and passing `cdp::runner`'s
`catalog_smoke_test`):

- **DISTMORE** `bright` modes 1-3 (`distmore_bright_1/2/3`) — needs a Head/Tail marklist
  with at least 2 pairs (4 marks); the smoke test's generic single-entry seeding can't
  satisfy that, so these three are in `KNOWN_FIXTURE_FAILURES` there, but were confirmed
  correct by hand with a real 4-mark list.
- **TS OSCIL** (`ts_oscil`) — the datafile sits *before* outfile in the real argv
  (`ts oscil indata outsnd downsample`), needing `before_outfile = true`; got this wrong on
  the first pass (usage text alone doesn't make the ordering obvious) and the smoke test
  caught it immediately. **Removed again 2026-07-27** on the user's call: it takes no input
  sound at all (it turns a hand-typed list of numbers into a tone), which doesn't belong in
  a waveform editor. The `before_outfile` mechanism stays — `ts_oscil` was not its only user
  (the `pitch altharms`/`octmove`, `repitch interp`, `formants put` and `oneform put` entries
  all rely on it), so removing it was never on the table. Do not re-add the entry.
- **SPIN STEREO** mode 1 only (`spin_stereo_1`) — modes 2/3 and `spin quad` all produce more
  than 2 channels, same "multichannel, out of scope" call as the mchanpan family below.
  Needs real stereo input (in `KNOWN_FIXTURE_FAILURES` for the same reason as
  `tostereo_tostereo`), confirmed correct by hand against `stereo_sine.wav`. Also found:
  `xbuf` (Buffer Expansion) too small for a nonzero Doppler Shift produces a "CANNOT
  PROCEED" memory error from the real binary — defaulted `xbuf` to 4 to avoid the trap.
- **MATRIX** modes 3 (`matrix_matrix_3`, exchange real/imaginary) and 4 (`matrix_matrix_4`,
  invert phase per channel) — despite the usage text saying "outfiles" (plural) for every
  mode, modes 3/4 confirmed to write exactly one output file each. Modes 1/2 (generate a
  matrix / apply a saved matrix file) shipped in batch 4, below.
- **PULSER** modes 1 (`pulser_pulser_1`, pitched from source brightness) and 2
  (`pulser_pulser_2`, packets from source start) — large (16-17 param) but mechanical once
  the real argv order was confirmed by hand. Mode 3 and `pulser multi` still open, see below.

**Shipped 2026-07-26** (batch 2 — "CDP Release 8 gap-list, batch 2" in `catalog_extra.toml`,
same verification standard as batch 1):

- **DISTMORE** `segsbkwd` all 9 modes (`distmore_segsbkwd_1..9`) — same marklist shape as
  `bright`, confirmed to take no other params at all (no splice/`-d` flags). Same
  `KNOWN_FIXTURE_FAILURES` situation as `bright` (needs ≥4 marks, smoke test seeds 1).
- **DISTMORE** `segszig` all 3 modes (`distmore_segszig_1/2/3`) — mode 1 needs a marklist
  (also in `KNOWN_FIXTURE_FAILURES`), modes 2/3 don't; mode 3 additionally takes an output
  Duration. All three confirmed to run against the real binary.
- **TWEET** all 3 modes (`tweet_tweet_1/2/3`) — its `PITCHDATA` param maps directly onto
  this catalog's existing `required_envelope` (Hz-scale breakpoint) shape. Its `EXCLUDE`
  positional mirrors `fofex extract`'s excludefile-or-`0` slot; confirmed the real binary
  accepts a literal `0` there, so it's modeled as a fixed always-0 param rather than a real
  exclude-file picker (this app doesn't yet support supplying real exclude-region data).
  `PKCNT`/`FRQ`/`CHIRP`/`MINLEVEL`'s exact CDP-enforced ranges aren't stated in the
  binary's own usage text, so their catalog ranges are conservative guesses around the
  values confirmed to work in a real run.

**Shipped 2026-07-26** (batch 3 — a pipeline fix, not just catalog data):

- **SPECULATE** (`speculate_speculate`) — **removed again 2026-07-27, do not re-add.** Its
  numbered `cutout*.wav` outputs are not audio: `sfprops` reports them as CDP pvoc
  *analysis* files, so every one of them would still need its own `pvoc synth`. The
  "confirmed working end-to-end" claim below was wrong. On top of that the output *count*
  depends only on how many analysis channels fall inside Min/Max Frequency (84 at the
  entry's own defaults) while each file's size scales with duration — measured: 1-second
  mono source → 84 files / 119 MB, 10-second source → 84 files / **1.3 GB** — and the app
  then tried to open a buffer and build a waveform cache per file, which froze it outright
  (reported from a manual test pass). Making it correct would need a per-output
  resynthesis pass and would still dump 80+ buffers into the Buffers panel, which is not a
  usable result here. The `plan_wav_glob` Ana-input branch it prompted is kept and still
  unit-tested; see that function's doc comment. Original (now superseded) note follows.
- ~~**SPECULATE** (`speculate_speculate`) — re-added after fixing the real gap batch 1 found:~~
  `pipeline::plan_wav_glob` (`model/cdp/pipeline.rs`) always wrote its input as a plain
  `in.wav` with no `pvoc anal` pre-pass, which only ever worked for a `Wav`-input glob
  process (`distcut`, `packet`, ...). Now branches on `def.input`: an `Ana`-input glob
  process gets the same single-lane `pvoc anal` pre-pass `plan_ana` gives every other
  Ana-domain process, reads that `.ana` file, and (unlike `plan_ana`) has no resynthesis
  step after — the process's own numbered outputs already are the final result. Verified via
  a new unit test (`glob_output_with_ana_input_gets_an_anal_prepass_and_no_synth_step`) and
  the full `catalog_smoke_test`. This does **not** fix `strands` mode 2's zero-input case
  below — that's a different, still-open gap in the same function (a zero-input glob
  process needs a variant that writes no `TempWavSpec` input file at all).

**Shipped 2026-07-26** (batch 4 — MATRIX modes 1 and 2, plus a new generic mechanism):

- **MATRIX mode 1** (`matrix_matrix_1`, "generate and transform") and **mode 2**
  (`matrix_matrix_2`, "apply saved matrix") — mode 1 confirmed to write two files despite
  the usage text's "outfiles" (plural): `out.wav` (the transform, already handled like any
  normal process) and `out.txt` (the generated matrix data, several MB of plain numbers).
  Capturing that second file needed a new generic `ProcessDef.sidecar_extension` +
  `PlannedJob.output_sidecar` mechanism (`pipeline::plan_wav`'s mono/`stereo_native` branch
  only — the dual-mono lane-split branch doesn't populate it, a known scope limit for a
  sidecar-producing process run on a stereo file through that path) — `cdp::runner` reads
  the sidecar's bytes before the job's temp dir is cleaned up, and a successful Apply then
  prompts **"Save Matrix As"** (`Dialog::SaveMatrixAs`) to keep it under a new `.matrix`
  extension (`ui/app.rs`'s `MATRIX_EXTENSION`) instead of losing it. Mode 2 applies a saved
  `.matrix` file via a new `ParamKind::FilePath` — a real file the user browses to
  (`Dialog::CdpParams.file_picker`, reuses `Dialog::LoadCurve`'s own `FilePanel` widget and
  render path) rather than an in-app buffer: confirmed the real binary accepts an absolute
  path directly regardless of the job's temp-dir CWD, so unlike `FormantBufferRef` there's
  no bytes-injection/temp-copy step needed — `plan_param` just emits the picked path
  verbatim. This is the deliberately **lighter** alternative to a full FormantBuffer-style
  in-memory-buffer mechanism (session design discussion, 2026-07-26) — no Buffers-panel
  entry, no cross-session persistence beyond the file itself; `App.last_matrix_path` just
  remembers the most recent save so the picker can preselect it for the
  extract-then-immediately-apply workflow.

**Post-ship fixes/improvements, same day (2026-07-26):**

- **Bug: "Save Matrix As" never appeared for a stereo file.** `plan_wav`'s dual-mono-lane
  branch (stereo doc, `matrix` is mono-only so `stereo_native = false`) never populated
  `output_sidecar` at all — only the mono/`stereo_native` branch did. Fixed by capturing the
  *first* lane's sidecar only (each lane's matrix is independently random-generated, so
  there's no single file representing both). Caught by a real end-to-end test
  (`real_matrix_apply_opens_save_matrix_as_stereo`) — the original fake-`/bin/sh`-job test
  only ever exercised a hand-built `PlannedJob`, never the real `plan_job` path, so it
  missed this.
- **Usability: mode 1's output was "clipped harsh noise" (user report).** Root cause
  researched and confirmed against the real binary, not a bug: output level scales with
  Analysis Channels (every output bin sums every input bin) — 4 channels clips not at all,
  16 needs about half the source level, 1024 (the original default) clips hard enough that
  CDP's own CLI suggests a ~92% cut first. Lowered the default from 1024 to 8, and added a
  new **"Auto Gain Reduction"** toggle (default on).

  First attempt: a formula-based pre-attenuation, `min(1.0, 2.0/sqrt(channels))`
  (`pipeline::matrix_auto_gain`, calibrated against a sine tone). User re-tested manually:
  "still clipping (though less than before)". Re-testing with white-noise content confirmed
  why — output level depends on the source's *content*, not just Analysis Channels (richer
  material accumulates more energy per output bin than a pure tone at the same channel
  count), so a fixed channel-count-only formula can't generalize.

  Replaced with an exact **two-pass "measure-then-apply" scheme**
  (`pipeline::plan_matrix_with_gain_calibration`, `MatrixGainCalibration`,
  `cdp::runner::resolve_matrix_gain_calibration` — user-specified design), exact rather than
  estimated because the matrix multiply is linear for a *fixed* matrix (scaling the input by
  `k` scales the output by exactly `k`, confirmed empirically): pass 1 runs the real mode-1
  transform on the source pre-attenuated by a fixed, guaranteed-safe `PREVIEW_ATTENUATION`,
  producing both the reusable matrix file (same sidecar as before) and a preview output whose
  peak — scaled back up by `1/PREVIEW_ATTENUATION` — is exactly what a full-scale input would
  have produced through this run's matrix; pass 2 re-runs the *original* input, now gained by
  the exact factor that brings that implied peak down to `TARGET_PEAK` (0.95), through mode 2
  with pass 1's saved matrix, guaranteeing no clipping regardless of channel count or content.

  `PREVIEW_ATTENUATION` itself needed a second correction during manual verification: -40dB
  (the value from the user's own example design) still let the *preview* pass clip on dense
  white-noise content at high Analysis Channels (confirmed by hand: -40dB-attenuated noise
  through 1024 channels still overflowed to a real peak of ~2.27) — a clipped preview
  corrupts the whole calibration, since the measured peak then understates the true implied
  full-scale peak and the computed final gain undershoots. Settled on -100dB after confirming
  by hand it leaves both a sine tone and full-scale-equivalent white noise unclipped even at
  the highest Analysis Channels option (16384) — free headroom, since float32's exponent
  range makes attenuating this hard essentially lossless.

  Verified two ways: `catalog_smoke_test` (default params, mono sine, 8 channels — passes
  through the real two-pass path end to end) and a dedicated real-binary test
  (`matrix_gain_calibration_avoids_clipping_on_sine_and_white_noise`, 1024 channels — the
  worst case that still runs in a reasonable time; 16384 takes ~90 CPU-seconds per single
  mode-1 run, too slow to run 4x over in a test) confirming peak ≤ ~`TARGET_PEAK` on both a
  sine tone and deterministic (fixed-seed xorshift) white noise.

  New plumbing: `TempWavSpec.gain: Option<f64>` (per-input-file linear gain, applied by
  `cdp::runner::write_temp_wav_spec` before writing the temp WAV — CDP has no gain flag for
  either matrix mode to pass it to directly), `PlannedJob.matrix_gain_calibration:
  Option<MatrixGainCalibration>` (replaced an earlier, single-pass `input_gain: Option<f64>`
  field from the formula-based attempt), and a deliberate, single documented exception
  (`catalog::builtin_toggle_params_always_carry_a_flag`'s `DELIBERATELY_FLAGLESS` list) to
  the catalog-wide "every toggle must have a flag" invariant, since "Auto Gain Reduction" is
  consumed entirely app-side and must never reach CDP's argv at all.

- **Bug: mode 2 ("Apply Saved Matrix") clips too when applied to a different file (user
  report, 2026-07-26).** Confirmed by hand: a matrix generated from a full-scale sine at 1024
  channels, applied via mode 2 to unrelated full-scale white noise, peaked at ~229 — worse
  than mode 1's own worst case, since a saved matrix's energy characteristics have no
  relationship at all to whatever new source it's applied to. Fixed by giving mode 2 its own
  "Auto Gain Reduction" toggle and two-pass scheme
  (`pipeline::plan_matrix_apply_with_gain_calibration`), simpler than mode 1's version since
  there's no matrix to *generate* here — `Matrix File` is already a real, fixed path
  (`ParamKind::FilePath`, emitted verbatim by the ordinary per-param loop), so both preview
  and final pass are just two ordinary mode-2 invocations differing only in which temp input
  file they read; no hand-built final args, no sidecar to capture (`output_sidecar: None`).
  Shares `matrix_matrix_1`'s `MATRIX_PREVIEW_ATTENUATION`/`MATRIX_TARGET_PEAK` constants (now
  module-level, not local to mode 1's function) and the same `DELIBERATELY_FLAGLESS`
  exception. Verified end to end against the real binary
  (`matrix_apply_gain_calibration_avoids_clipping_on_a_mismatched_source`): generates a real
  matrix from a sine via mode 1, applies it via mode 2 to unrelated white noise, confirms no
  clipping — the exact mismatched-source scenario the user reported.

- **UX: "Save Matrix As" now shows an explicit "Enter:save  Esc:discard" hint (user request,
  2026-07-26).** Esc already discarded correctly before this — `handle_dialog_key`'s generic
  `KeyCode::Esc` arm just closes the dialog without calling `save_matrix_as` — but nothing
  told the user that was safe/intentional rather than an accidental loss, which matters more
  here than for this dialog group's other members since mode 1's matrix is randomly
  regenerated every run and a discarded prompt can never get the exact same data back. Added
  as a one-off exception in `render_dialog`'s shared simple-text-dialog block (the other
  members — Normalize, Resample, Rename Marker, etc. — show no hint at all and don't need
  one). Locked in with a real test
  (`esc_on_save_matrix_as_discards_without_writing_a_file`) confirming Esc writes no file and
  leaves `last_matrix_path` untouched, not just that the hint text renders.

**Tried and dropped this session** — real, reproducible problems, not catalog mistakes:

- **ENVCUT mode 2** — hits the *exact same* "Attack too long for envelope event" bug mode 1
  was already excluded for (below), confirmed even when a window lands exactly on
  end-of-file with zero truncation needed. Mode 2 is not a workaround for mode 1's bug.
- **PULSER SYNTH** (all modes) — the real binary segfaults (exit 139) right at the end of
  synthesis; the output file it had started writing is left with a corrupt/unwritten
  header. A real CDP bug, same class as `specenv`'s core dump below.
- **FOFEX EXTRACT mode 2** — its usage text's 4-argument form (`infile outfile
  pitch-brkpnt-data time`) doesn't match what the real binary actually requires ("Insufficient
  parameters on cmdline" against exactly that argv); a plausible 5th "excludefile" placeholder
  just moves the error elsewhere ("brkpnt_files not permitted"). Needs a dedicated
  bisection pass against the real binary, not a guess — see `fofex_extract`/`fofex_construct`
  below for the rest of this binary's scope.

## Partial coverage — worth expanding

- **SPECFNU** — 11 of 23 modes cataloged now (1,2,3,4,5,6,8,9,10,19,23 — modes 6/10/23
  shipped 2026-07-26, batch 5). Of the remaining 12: modes **11-16 and 18 all reproducibly
  crash the real binary** ("double free or corruption", SIGABRT) — confirmed
  value-independent (mode 11 crashes even with a no-op `octshift=0`) and unconditional
  across every param/flag combo tried, the same bug class already known for mode 19. Modes
  **7 and 17** need a new "pitch-grid definition" `ParamKind` (a bespoke `#HS`/`#HF`/
  `#SCALE`/`#ELACS` text format shared with mode 18's `DATAFILE` and `tweet`-adjacent
  processes) that doesn't exist yet. Mode **20** is separately broken ("Writing output will
  overrun buffer" with `-s`; silently truncated/empty output without it). Modes **21/22**
  only output text/data with no audio at all, out of scope like `strands`/`refocus` below.
  Mode 6's own `-x` flag independently errors ("Unknown mode in pass 0", reproducible
  regardless of what else is on the command line) — omitted from its entry.
- **PULSER** mode 3 (`spacedata` is a tri-state param — literal `0` for stereo, *or* a
  string of channel numbers, *or* a datafile path — doesn't fit any existing `ParamKind`)
  and `pulser multi` (needs an open-ended `infile1 [infile2 ...]` list, see the
  variadic-input section below) — not attempted yet.
- **PULSER SYNTH** mode 1 only, if revisited: mode 1's `partials-data` is a fixed `pno
  level` pair per line (fits `Table` with 2 columns) but modes 2/3 use a variable-length
  `time pno1 level1 [pno2 level2 ...]` row shape that doesn't fit any `ParamKind` (same
  "variable column count" problem as `multisynth`, below) — moot for now since mode 1
  itself segfaults (above), but worth knowing if a future CDP build fixes that crash.

## Real gaps — binary present, usage text confirms it's a normal single-file transform

These have no known blocker; each just needs a `[[process]]` entry (or a small family of
them) authored the way the rest of `catalog_extra.toml` was, verified against the real
binary's own usage text (and, ideally, a real run — see this session's `ts_oscil`/`matrix`
findings for why usage text alone isn't always enough):

- **FOFEX** construct (all modes) — depends on chaining from `fofex extract` mode 1's
  two-file output (an audio "fofbank" + a `fofinfo` textfile), a multi-file-output shape
  this catalog doesn't model yet; extract mode 1/3 have their own multi-output quirks too
  (see the dropped mode 2 above). The whole binary needs a dedicated pass.
- **FTURANAL** (anal, synth) — `anal` extracts spectral features to a textfile (no audio
  output at all — same "non-audio-output" gap as `strands`/`refocus` below); `synth`
  reassembles a mono file from that data, but its practical input would normally be
  `anal`'s own output, which this app can't produce. Needs investigation into whether
  `synth` has any standalone use without `anal`.
- **SPECTUNE** — `spectune tune mode infile (outfile) params`, mode-dependent shape not
  yet investigated.
- **TSCONVERT** — pure text-to-text data conversion, no audio in/out at any point (unlike
  `ts oscil`/`ts trace`, which at least take that text data and turn it into a sound) —
  same "doesn't fit this catalog's audio-process premise" call as `asciiget` below.
- **TS TRACE** — its `harmdata` param is a real datafile *or* the literal `"0"` (meaning
  "pure sinetone") in place of a filename — a "file-or-sentinel" shape no `ParamKind`
  currently models (`ts oscil` avoided this, its own params are all plain).

## Multichannel — same "out of scope" call as the mchanpan family

`catalog_extra.toml`'s own CDP-WASM-SUITE gap-list note already excluded
`mchanpan`/`abfpan`/`panorama`/`spacedesign`/`texmchan` because "this app's UI/audio path is
stereo-focused and untested beyond 2 channels" — the same reasoning applies to every one of
these, all of which produce (or, for `pairex`, expect as *input*) more than 2 channels:

- **PAIREX** — extracts a channel pair *from* a >2-channel file; this app's document model
  can technically hold arbitrary channel counts (`Vec<Vec<f32>>`, no hard cap in `io.rs`),
  but there's no realistic way to get a >2-channel file into a documented, working state in
  this app to run it on in the first place.
- **CRUMBLE** — 8- or 16-channel output (mode-dependent).
- **SPIN** modes 2/3 and **SPIN QUAD** (all modes) — 3-8 channel output.

## Variadic-input gaps — DONE (2026-07-26)

The architecture gap is closed: `IoKind::VariadicWav` (a flat ordered list) and
`IoKind::GroupedWav` (two channel-role groups) plus `pipeline::plan_variadic_wav` and
`ui::app`'s `CdpVariadicInput` ordered multi-select picker. In every case input 1 is the
active selection and the picker supplies inputs 2..N, exactly as a dual-input process's
second input already works. See catalog_extra.toml's "batch 6" header for the full findings.

- **PULSER MULTI** — DONE, all three modes (`pulser_multi_1/2/3`).
- **TESSELATE** — DONE (`tesselate_tesselate`), stereo-only (chans fixed at 2).
- **REPAIR** — DONE (`repair_repair`), stereo-only, `output = "wav_glob"`.
- **CRYSTAL** — DONE, modes 1 and 2 (`crystal_rotate_1`/`crystal_rotate_2`). Its `VDAT`
  companion datafile is a compound two-section format (XYZ vertex triples, then a time/value
  envelope), which is now `ParamKind::CrystalVdat` — see catalog_extra.toml's "batch 7"
  header and the section below for what shipped.

### Hard-won lessons from this batch

- `pulser multi`'s usage line for modes 2-3 (`infile1 [infile2 ......] infile outfile dur`)
  is simply **wrong**. There is no extra input file. `pulser.c` gives mode 3 (internal index
  2) a `SPACEDATA` special-data argument that sits *after* the outfile and is an output-channel
  string or datafile, not an infile; mode 2 has no extra argument at all.
- `get_channel_string` treats a literal `"0"` as mono output; every other value yields an
  **8-channel** file (verified with `"12"` and `"1234"`). So mode 3 ships with that argument
  fixed at `"0"`.
- `pulser multi` is `MANY_SNDFILES` internally and hard-rejects fewer than **2** input files
  in *all three* modes — including mode 1, whose usage line implies one is enough. That's why
  `ProcessDef.min_inputs` exists. `tesselate`/`crystal rotate` are `ONE_OR_MANY_SNDFILES` and
  really do accept a single file.
- `tesselate`'s `[-ffrom]` flag is documented but **not implemented** (`set_vflgs` declares no
  flags; the code that would use it is commented out) — "Unknown flag -f on command line."
  Same precedent as `repeater`'s documented-but-rejected `-s`.
- `tesselate` at chans=2 genuinely *does* use multiple inputs (`layercnt = infilecnt *
  outchancnt`): 1/2/3 sources produced 4.0s/4.4s/4.8s of output from identical params. Its
  TYPE must be strictly less than CHANS, so at stereo it is 0 or 1 only.
- `tesselate`'s datafile is **transposed** relative to every other table param: exactly two
  lines, one per *column*, with one entry per input file. Hence `ParamKind::Table.transposed`.
- `repair repair` writes **multiple** outputs (`infilecnt/chans` of them), named by inserting
  `_<n>` before the extension (`out.wav` → `out_0.wav`, …) — hence `output = "wav_glob"` with
  a `"out_"` prefix. Its chans is restricted to {2,4,5,7,8,16}, and positionally-paired
  sources must be the same length ("FILES 0 AND 1 ARE NOT THE SAME SIZE").
- All four reject non-mono input ("File x.wav is not of correct type (must be mono)") and
  reject a sample-rate mismatch between inputs, so `plan_variadic_wav` sends only each
  input's first channel and `plan_job` rate-checks every input against input 0.

### CRYSTAL — shipped (2026-07-26)

`crystal_rotate_1` (mono) and `crystal_rotate_2` (stereo) are in the catalog. Modes 3-9
(8-channel) and mode 10 (one file per rotated vertex set) remain out of scope, same
stereo-only exclusion as CRUMBLE/SPIN.

What was built:

- **`ParamKind::CrystalVdat`** — the catalog's first *compound* datafile param: one argv
  token, one file, two structurally unrelated sections inside it. Deliberately not split into
  a `table` plus a `required_envelope` number; see that variant's own doc comment for why
  (CDP takes one filename, and the section boundary is line shape, not a delimiter).
  It declares no bounds at all — every one is fixed by `crystal.c` and lives as a
  `CrystalVdat` associated constant that the writer, the validator and the editor all share.
- **The editor is two existing editors, made polymorphic**, rather than a new compound
  widget. `ui::app`'s `CdpEnvelopeTarget` lets the graphical breakpoint editor draw the
  envelope section (fixed 0-1 value axis, no backing `CdpField::Number` at all), and the
  symmetric `CdpTableTarget` lets the multi-column table editor edit the vertices as a fixed
  X/Y/Z grid. `e` opens section 1, `e` again switches to section 2, `v` switches back, and
  each switch commits the section being left.
- **Vertex/input-count mismatch is pre-blocked**, in `pipeline::check_compound_param_data`
  rather than passed through to CDP — see that function's doc comment for the reasoning. It
  mirrors CDP's condition exactly, including the `infilecnt > 1` escape.

Verified against the real binary and `dev/science/crystal.c`:

- `crystal rotate <mode> fi [fi2..] fo vdat rota rotb twidth tstep dur plo phi
  [-ppass -sstop -afatt -Pfpresc -Ffslope -Ssslope]`. 7 positional params, 6 flags. Note the
  datafile sits **after** the outfile, so no `before_outfile` is needed.
- Ranges from `setup_crystal_param_ranges_and_defaults`: ROTA/ROTB ±10 (default 0.1),
  TWIDTH/TSTEP 0.01-3600 (default 1), DUR 0.1-7200 (default 20), PLO/PHI 0-127 (36/72),
  PASS 16-4000 (400), STOP 50-8000 (800), FATT -96-0 (-60), FPRESC 0-1 (0.9), FSLOPE/SSLOPE
  0.1-10 (0.7). `stop - pass >= 50 Hz`; pass/stop are silently swapped if reversed; DUR must
  exceed both TSTEP and TWIDTH; PLO and PHI must differ.
- `set_param_data(ap, CRYSTALDAT, 7, 7, "DDDDdDD")` — only DUR is constant-only; every other
  positional accepts a breakpoint file, and all six flags are constant-only.
- VDAT format: lines with exactly 3 numbers are vertex triples and must all come first; the
  first line with any other count begins the envelope. `;` starts a comment. Envelope times
  start at exactly 0 and strictly increase; values are 0-1 with the first and last exactly 0.
  **Write the envelope 2 numbers per line** — a 3-number envelope line is re-read as another
  vertex, and the run then fails with "No envelope data found" (reproduced).
- **Correction to this file's earlier note**: the `X²+Y²+Z² < 1` constraint is **not**
  documentation-only. `handle_the_special_data` calls `get_vectorlen` per vertex and rejects
  `sqrt(x²+y²+z²) > 1` with "vertex N lies outside the unit sphere". Reproduced with a
  (0.9, 0.9, 0.9) vertex, whose coordinates are each individually inside -1..1. That is why
  `CrystalVdat::validate` carries a cross-axis check no per-column clamp could express.
- `ONE_OR_MANY_SNDFILES`, so it genuinely runs with just the selection — no `min_inputs`.

## Blocked — binary not present in this CDP install

Not in `cdp/` at all (confirmed via `find`/`ls`), so these can't be wired up without first
obtaining/building an actual CDP Release 8 binary set — this checkout's `distort` binary
still reports itself as "CDP Release 7.1 2016", so the install here is a mix of older
binaries plus some (but not all) R8 additions:

- **DISTWARP**
- **ANA2PVX**
- **PVOCEX2**

## Already investigated and blocked — do not re-attempt without addressing the root cause

Found already documented in `catalog_extra.toml`'s own comments from prior sessions:

- **ENVCUT mode 1** — binary reliably rejects the last (truncated) segment with "Attack too
  long for envelope event", reproduced across multiple test files/param combos. A real CDP
  bug, not an argv-shape problem.
- **SPECENV** — binary reliably core-dumps at the end of processing regardless of Window
  Size, Balance, or toggle flags. Real CDP bug, same class as `focus freeze`'s earlier
  removal.
- **SUPPRESS** (partials, TIMESLOTS param) — its second breakpoint column is an absolute
  end-time that must exceed the first column's start-time; the generic `required_envelope`
  (time, value) editor has no way to enforce that pairing. Revisit if a start/end-pair
  envelope editor variant is ever built.
- **MULTISYNTH** — its score format (instrument name + a variable-length run of
  time/pitch/loudness/duration 4-tuples per line) doesn't fit any existing `ParamKind`,
  including `Table` (which requires a fixed column count).
- **STRANDS mode 2** (the only sound-output mode) — blocked by an *app-side* gap, not a CDP
  bug: `plan_job`'s `IoKind::WavGlob` branch already fails cleanly (`PlanError::UnsupportedInV1`,
  confirmed by `glob_output_with_no_input_errors_cleanly_instead_of_panicking` —
  the panic this note originally worried about is already prevented) for a zero-input
  process, but `plan_wav_glob` itself still has no zero-input variant to dispatch to — it
  always writes a real `TempWavSpec` from a real `InputSpec`. The 2026-07-26 fix only added
  an `Ana`-input branch (for `speculate`, above); a zero-input branch (no temp `in.wav` at
  all) is a separate, still-open piece of the same function. Modes 1/3 output pitch-data
  text, out of scope like the rest of the pitch-curve family.

## Utility, likely out of scope entirely

- **ASCIIGET** — dumps a text file's characters as ASCII decimal codes. A developer/debug
  utility, not an audio transform — doesn't fit this catalog's "process acts on a
  soundfile" premise. Probably not worth adding.

## CDP's own "currently undocumented" processes

- **CHIRIKOV** — already cataloged.
- **FEATURES** — not cataloged. Uses an analysis file to find prominent features; check
  fit against the existing analysis-consuming processes before treating as a plain gap.
- **REFOCUS** — outputs a *set* of generic-named envelope textfiles for a group of sounds,
  no direct audio output. Likely the same "non-audio-output data process" category as
  `strands` modes 1/3 — probably out of scope until/unless this app grows a use for
  multi-file text-envelope output.
