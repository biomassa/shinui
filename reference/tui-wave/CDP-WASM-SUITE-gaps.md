# CDP-WASM-SUITE processes we don't implement

Cross-reference of every named process/generator in CDP-WASM-SUITE
(https://cdp-wasm-suite.github.io) against our catalog
(`src/model/cdp/catalog.toml` + `catalog_extra.toml`, 322 entries as of 2026-07-22).

**Method:** every item below was checked against the *real* CDP binaries in `./cdp/`
(usage text, `./cdp/<bin>` with no args or `./cdp/<bin> <mode>`), not just against our
catalog or guessed from memory — matches this project's established rule of verifying
against the real binary rather than trusting docs (see `docs-may-be-stale` in project
memory). Confidence is marked per item.

**Version note:** every binary's usage banner prints `CDP Release 7.1 2016`, which is
stale/wrong — `strings` on the binaries shows they were actually built from
`/home/dingus/scripts/CDP8`, a live git checkout of
[github.com/ComposersDesktop/CDP8](https://github.com/ComposersDesktop/CDP8) (HEAD
`28bc42c`, 2026-06-08), whose own `README.md` identifies it as **"CDP System Software,
Release 8"** (full release 2023-10-24, ~80 new Trevor Wishart programs added since the
classic 7.x line). The individual programs' embedded version-string constant was
apparently just never bumped when the project moved to Release 8 — a handful of binaries
(`glisten`, `chirikov`, `multisynth`, `spin`) don't print a version banner at all, which is
consistent with being newer additions. `CDP8/docs/r8groups.txt` and
`CDP8/docs/current-notes.txt` (CDP's own internal release notes) directly corroborate
several findings below: `r8groups.txt` explicitly groups `spin` under "Multichannel tools"
("spin stereo image across m/c stage"), confirms `distmore`/`distcut`/`distmark`/`distrep`/
`distshift`/`quirk`/`scramble`/`splinter` as the Release-8 waveset-distortion family, and
`envspeak`/`distmore`/`flatten`/`stutter` as the Release-8 speech-processing family — all
matching the gaps found independently below. `current-notes.txt` confirms `clip` modes 1/2
exactly as found via usage text, and describes `multiosc` as "Oscillation of oscillation
[...] of oscillation" — a direct textual match for "Nested oscillator," strengthening the
§ correction below from "possibly covered" to a confident match.

Companion file: `CDP-WASM-SUITE-analysis.md` (grouping logic + full rename/regroup
proposal). This file is scoped to *gaps only*.

---

## Confirmed gaps — real CDP binary exists, we don't wrap it

### FILTER & DYNAMICS

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Resonant notch | `filter variable` mode 1 | Entire `filter variable` submode (4 modes) is unused by us. |
| Resonant band-pass | `filter variable` mode 2 | ” |
| Resonant low-pass | `filter variable` mode 3 | ” |
| Resonant high-pass | `filter variable` mode 4 | ” |
| Boost/cut band | `filter fixed` mode 3 | `filter fixed` modes 1/2 (boost/cut below or above a frequency) are also unused — only a bonus, not separately named by CDP-WASM-SUITE. |
| Iterated filter bank | `filter iterated` | Cumulative filtering by a filterbank, driven by a pitch/amp datafile. Entirely unused; distinct from the `filter bank` submode we already wrap (which the WASM-SUITE calls "Harmonic filter bank" — already covered, see rename file). |
| Clip (level clip) | `clip clip` mode 1 | We only wrap mode 2 ("clip half-waveforms at a fraction", currently mistitled "Clip Fraction" — see rename file). Mode 1, plain level-based clipping, is missing. |

### WAVESET DISTORTION

All within the `distort` binary. Confirmed via `./cdp/distort` usage text; we currently
wrap only `average / delete / divide / fractal / interact / interpolate / multiply / omit
/ repeat / replace / reform` (3 reform sub-shapes).

| CDP-WASM-SUITE name | Real binary/mode |
|---|---|
| Waveset reverse | `distort reverse` |
| Waveset telescope | `distort telescope` |
| Waveset pitchwarp | `distort pitch` |
| Waveset band-filter | `distort filter` |
| Waveset scramble | `distort shuffle` |
| Waveset overload | `distort overload` |
| Waveset envelope | `distort envel` |
| Harmonic distortion | `distort harmonic` |

(`distort` also has `cyclecnt`, `pulsed`, `repeat2`, `replim` modes with no obvious
CDP-WASM-SUITE name match — noted for completeness, not a required gap.)

### GRANULAR

| CDP-WASM-SUITE name | Real binary/mode |
|---|---|
| Reorder grains | `grain reorder` |
| Align grains (2 sounds) | `grain align` |

### SPATIALISATION

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Spin stereo image | `spin stereo` / `spin quad` | Entire `spin` binary unused. |
| B-format pan | `abfpan` / `abfpan2` / `abfdcode` | Entire 1st/2nd-order Ambisonic B-Format pan+decode family unused. Exact-name match to their menu item. |
| Multichannel spread | `mchanpan` mode 4 (or 3) | "Spread source gradually from a centre, across several channels" is mode 4's literal description. Entire `mchanpan`/`mchanrev`/`mchiter`/`mchshred`/`mchstereo`/`mchzig`/`texmchan`/`panorama`/`spacedesign` multichannel family is unused — this is the single largest unclaimed binary family in the whole catalog (9 binaries, 0 wrapped). |

### MIX

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Mix two sounds | `submix mix` (or `nmix`, `newmix`, `multimix`) | **We have no plain audio-mix operation of any kind** — not via CDP, not native. `combine` (already wrapped) is spectral-domain only (mean/sum/diff/etc. on `.ana` files), not a raw-sample additive mix. This is arguably the most surprising gap in the whole catalog: mixing two buffers together is one of the most basic operations an audio editor can offer, and CDP-WASM-SUITE treats it as a first-class top-level menu item on its own. Worth considering as a **native** (`commands/`) feature rather than a CDP shell-out, the same way Gain/Normalize/Fade are native — a sample-domain add-and-optionally-normalize doesn't need CDP's process/temp-file machinery at all. |

### TEXTURE

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Texture (event cloud) | `texture` (13 modes: `simple/grouped/decorated/ornate/motifs/predecor/preornate/motifsin/postdecor/postornate/timed/tmotifs/tmotifsin/tgrouped`) | Entire binary unused. This is one of CDP's best-known synthesis tools (stochastic multi-voice composition built from a bank of source sounds, driven by a notedata/harmonic-field score) — a real, substantial gap, not a small one. Needs its own scoping pass since the parameter surface (notedata file format, harmonic fields, packing/scatter/timegrid) is large. |

### SPECTRAL — correction, not actually a gap

**"Fold into range"** is very likely already covered: `focus_fold` ("Focus Fold" in our
catalog) — *"Transposes the frequency spectrum to a set range"* — is a closer semantic
match than the `specfold` mode-1 guess above. We already wrap it. Treat this as a rename
candidate (see `CDP-WASM-SUITE-analysis.md`), not a gap.

### GENERATE — correction, softened

**"Nested oscillator"** is very likely covered by `multiosc` ("Multiosc Four Op FM",
already wrapped) — CDP8's own `current-notes.txt` describes it as "Oscillation of
oscillation [...] of oscillation of oscillation" (its 3 modes), which is close to a
verbatim match for "nested oscillator." Treat as already covered (rename candidate, see
analysis file), not a gap.

### PITCH-DATA

| CDP-WASM-SUITE name | Real binary/mode |
|---|---|
| Invert pitch contour | `repitch invert` |

Our "pitch curve" subcategory already wraps most other `repitch` pitch-data modes
(`approx/exag/insertsil/insertzeros/interp/noisetosil/pchshift/pitchtosil/quantise/
randomise/smooth/vibrato`) — `invert` is the one submode we're missing.

### SPECTRAL (PVOC menu)

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Glisten (partition) | `glisten` | Entire binary unused. CDP-WASM-SUITE kept CDP's own binary name verbatim here — one of the few places it didn't rename away from the raw CDP term. |
| Fold into range | `specfold` mode 1 ("Fold the spectrum") | We already wrap `specfold` mode 3 (randomise, titled "Specfold Randomise"). Mode 1 (fold) and mode 2 (invert spectrum) are unused — mode 1 is the "fold into range" match. |

### SYNTHESIS

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Sound packet | `packet` mode 2 (forced packet, created at a specified time) | Entire binary unused. |
| Wave-packet synth | `packet` mode 1 (found packet, isolated from an existing sound) | Same binary, other mode. |

### GENERATE menu

| CDP-WASM-SUITE name | Real binary/mode | Notes |
|---|---|---|
| Chaotic (Chirikov) | `chirikov` (4 modes: Standard map / Circle map / two breakpoint-file variants) | Entirely unused. Exact-name match — CDP-WASM-SUITE named this node directly after the real CDP binary. |
| Multisynth (score) | `multisynth` | Entirely unused. Exact-name match. A full score-driven multi-instrument (flute/clarinet/trumpet/violin/cello/piano) synth engine — large parameter surface (a text score format), substantial scoping effort if pursued. |

---

## Unresolved — could not confirm a matching CDP binary in this build

These four PVOC-menu items didn't match any binary in the full 220-binary scan of
`./cdp/`, including `spec`, `spectrum`, `suppress`, `blur`, and `filter` (all checked
directly). Real CDP has no standalone "spectral band-pass/notch" binary distinct from the
already-checked `filter fixed`/`filter variable` (which operate on plain soundfiles, not
`.ana` spectral files, per their own usage text). Best guess is these are UI-level presets
in CDP-WASM-SUITE built from an existing spectral tool's frequency-range parameters (e.g.
`hilite band`, which we already wrap) rather than distinct binaries — but this is a guess,
not a verified finding, and shouldn't be treated as either "gap" or "already covered"
without checking CDP-WASM-SUITE's own source (it's open source, so if this matters later
its actual DSP call can be traced there instead of guessed at here).

- Spectral low-pass
- Spectral high-pass
- Spectral band-pass
- Spectral notch
- Shuffle windows (candidate: some kind of pvoc-frame-order shuffle; no distinct binary found — `pvoc` itself only has `anal`/`synth`/`extract`)

Also unresolved, low-confidence pairing to a specific mode rather than a whole missing
binary:

- **Tremolo (narrowing)** — real CDP's `tremolo` binary already has a `FINENESS`
  parameter described in its own usage text as "squeeze width of tremolo" (i.e.
  narrowing). This may just be CDP-WASM-SUITE surfacing that parameter as its own
  preset/node rather than a separate binary or mode — check whether our existing
  "Tremolo (Linear)"/"Tremolo (Logarithmic)" entries already expose a fineness param
  before treating this as a gap.
- **Amplitude ramp** — no CDP binary or mode literally named "ramp" was found. CDP-WASM-
  SUITE's generic "Breakpoint envelope" control node (their CONTROL group) can be wired
  into any numeric input including gain, so this may just be "Gain fed by a 2-point
  breakpoint envelope" composed in their UI rather than a distinct process at all.
- **Wavetable (half-wavesets) / Wavetable + sine** — `waveform make` (which we already
  wrap) extracts a wavetable from a chosen cycle-count or duration of source; whether
  CDP-WASM-SUITE's two extra wavetable variants are real distinct binary modes or UI-level
  presets built from `waveform make` + `distort reform` wasn't confirmed.
- **Delay / resonance** — real CDP's delay-family binaries (`tapdelay`, `newdelay`,
  `cascade`, `sfecho`, `reverb`, `rmverb`) are all *already* wrapped by us in some form;
  this is likely already covered under one of our existing delay processes rather than a
  gap, but which one maps 1:1 to CDP-WASM-SUITE's specific "Delay / resonance" node wasn't
  confirmed — see rename file for the candidate mapping.

## Not CDP at all — custom to CDP-WASM-SUITE

These appear as named nodes in CDP-WASM-SUITE's Generate/Process menus but have **no
backing CDP binary anywhere in the 220-binary scan** of this CDP Release 8 build. They are
either novel synths CDP-WASM-SUITE built itself on top of (or alongside) the CDP catalog,
or features of an even newer/different CDP release than the one in `./cdp/`:

- Additive synth
- Duffing oscillator
- Faust effect / Faust generator (a full DSP language integration, not a CDP process —
  structurally out of scope for a "wrap the real CDP binary" architecture regardless)
- Silence (generator) — trivial to add, but as a **native** feature (write N seconds of
  zeros), not a CDP wrap; no CDP binary does this as a dedicated generator either.

These aren't really "gaps" in the sense of "a CDP process we failed to wrap" — pursuing
any of them (other than trivial Silence) would mean writing original DSP, not shelling out
to an existing binary, which is a different scope of work than everything else in this
file.
