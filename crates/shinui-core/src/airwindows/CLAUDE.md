# Notes for src/airwindows/

This file loads when Claude works under `src/airwindows/`. The root CLAUDE.md has the project-wide rules.

### Channels: mono or stereo only

`InputChannels::MonoOrStereo` accepts 1 or 2 channels and refuses 3+. `cdp_params_blocker` shows
this inline and dims Apply. A 56-channel take is refused, not split into lanes, because upstream
duplicates its state by hand as `L`/`R` members and several plugins couple the two channels. Running
15 independent pairs would give a result that looks reasonable and is wrong. A **mono** buffer feeds
both legs and keeps the stereo result, so the document gets wider. `CdpProcessCommand` already
tracks `channels_before`, so undo narrows it again.

Because of that widening, `the_real_multichannel_entries_declare_a_coherent_channel_shape` applies
only to CDP. Its rule (declaring `input_channels` implies `output_new_buffer`) held while only CDP's
MULTICHANNEL family used the field, where declaring a width and changing the count were the same
thing. Airwindows separates them: it declares a width as a *constraint*, and for stereo input
changes nothing. `output_new_buffer` guards against a *narrowing* splice; making every saturator
open a new buffer would be cost without that risk.

### Reverb tails

An effect with a decay keeps sounding after its input stops. The runner feeds the same instance
silence (the instance's state *is* the tail) and collects the output. `tail_frames` is 0 for most of
the catalog.

The threshold is **relative to the peak of the rendered output** (-80 dB, past RT60), not absolute.
This matters in both directions. An absolute floor cuts a loud reverb early. Worse, it never ends
for the console and tape emulations that output a constant noise floor by design, and would append
`TAIL_MAX_SECONDS` of hiss every time. The tail must be under the threshold for a *continuous*
second, because a delay line is quiet between taps, and stopping at the first quiet block would cut
everything after the first gap. That costs only render time, because the tail is then trimmed back
to its last audible sample.

**Where the tail goes** depends on what follows the selection. In the middle of a file it rings
*over* the following audio, mixed in: the file length does not change and nothing moves in time,
like an insert effect in a DAW. Inserting instead would push the rest of the file out of time, which
is almost never what applying reverb to a phrase means. At the end of a file there is nothing to
ring into, so the rest is appended. Both cases are one expression: the splice extends past the
selection by the part of the tail that has audio to land on. When Apply writes to a new buffer
(`Ctrl+B`), the whole tail is kept and nothing is mixed in.

Markers work without extra code. `CdpProcessCommand` restores in-range marks *exactly* when the
length change is within `timing_tolerance`, and lets the primitives move later marks. Passing the
**appended** length as that tolerance is right in both cases: marks inside keep their own samples
instead of being scaled across a longer result, and marks after move by exactly as much as their
audio moved. `timing_tolerance(Category::Airwindows)` is 0 (the render is sample-exact), and the
extension is passed per run.

### Chains

The chain frame stack does not depend on the backend, and a chain can mix all backends. This already
caused one bug. `tick_airwindows` handled *completion* correctly from the start, so the chain looked
backend-independent. But `submit_current_chain_stage` has a branch per backend, and the Airwindows
branch was missing: an Airwindows step fell through to the CDP code and tried to run its catalog
`bin` (`Reverb/kCosmos`) as a program in `cdp_dir`. Shipped in 2.8.0, fixed in 2.8.1. A new backend
needs the branch in both places.

`submit_airwindows_chain_step` also narrows its input to the channel count the plugin accepts. The
running buffer of a chain is whatever the previous step produced, and `cdp_params_blocker` never
checked it, unlike the standalone path.

**Tails stay in a chain** and are not trimmed per step. A decay that reaches the next step is
processed by it (a reverb into a saturator should saturate the tail). Trimming made a chain sound
different from the same effects applied one at a time, and a chain must not do that. So the running
buffer grows by each decay.

### UI

`ExtProcess` (`Alt+X`) replaced the `CDP+Praat` menu. The old name listed its backends, so a third
backend broke it, and it never covered the pitch-curve and formant entries that were already there.
Those entries now have a `CDP ` prefix, because they need that backend. `Ctrl+P`/`Ctrl+H` did not
change, and the `Action`/`Dialog` variants keep their CDP names (a label change, not a refactor).

Every browser row and every chain step has exactly one pale backend badge (`[cdp]`, `[pr]`, `[air]`)
from `cdp_backend_badge`, shared so the two places cannot differ. CDP gets a badge too. With two
backends, "no badge" meant the other backend; with three it would mean CDP by elimination, which is
harder to read than a five-character tag. Only `[cdp]` can appear next to `[pvoc]`, because the
spectral domain is part of CDP.

### Testing, and two upstream quirks

The whole-catalog smoke test instantiates and renders **all 500 plugins in 0.05s**, with no
environment gate and no `--release`. The Praat equivalent runs ~350 subprocesses. Running in-process
is the biggest testing advantage of this backend.

Tests written with wrong assumptions found two upstream behaviors:

- **`BezEQ` names two of its five parameters `"x"`.** Repeated names are valid, so the check for a
  missing `break` in a `getParameterName` switch looks for *all* names identical (the fallthrough
  signature), not for unique names.
- **`fpdL`/`fpdR` are seeded by consecutive `rand()` calls**, so the two legs have independent dither
  and a mono source cannot give bit-identical outputs. The difference is ~1e-8, about -145 dBFS, the
  same residue the null tests of airwindows-lv2 accept. So that assertion uses an epsilon, not
  equality.
- **Feedback plugins are not repeatable at all (measured 2026-12-07).** In a reverb such as
  `Galactic`, the feedback grows that dither difference: two serial renders of the same input
  differ by about 0.02 from roughly 50 ms in. The tail detector's end point also moves by a few
  thousand frames (273513–275696 over six runs). Non-feedback plugins (`Density`,
  `Console7Channel`, `PurestDrive`) stay at ~1e-8. For shinui's node cache this means a cached
  reverb render is *a* render, not *the* render; it is reused until something upstream changes.
