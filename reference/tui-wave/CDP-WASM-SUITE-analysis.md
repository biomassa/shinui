# CDP-WASM-SUITE: structure analysis, and a full regroup/rename proposal for tui-wave

Source: https://cdp-wasm-suite.github.io ("CDP for Web") — a browser/WASM port of CDP with
a curated process catalog, GEM/Atari-ST-styled retro UI, and (per its screenshots) a
node-graph patching mode as well as a traditional menu mode.

Companion file: `CDP-WASM-SUITE-gaps.md` (real CDP processes they wrap that we don't, all
verified against the actual binaries in `./cdp/`). This file covers the *grouping logic*
and a *rename/regroup proposal* for what we already have.

---

## 1. Their menu structure, as transcribed from the screenshots

**Process menu:**
CONTROL (Breakpoint envelope) · PITCH & TIME (Transpose/speed, Gain, Stack/harmoniser) ·
FILTER & DYNAMICS (16 items: lopass, noise gate, gate-remove-gaps, clip, clip half-waves,
boost/cut band, sweeping ×4, resonant ×4, phaser, shudder, iterated/harmonic filter bank)
· ENVELOPE (8: tremolo ×3, swell, emphasise attack, dovetail, fade-to-silence, ramp) ·
DELAY & REVERB (5: tuned delay, delay/resonance, convolution/plain/room reverb) · WAVESET
DISTORTION (20 items, all waveset-domain) · GRANULAR (9) · SPATIALISATION (4: pan, spin,
b-format, multichannel) · EXTEND & SEGMENT (9) · COMBINE (convolve) · MIX (mix two sounds)
· TEXTURE (event cloud) · PITCH-SYNC GRAINS (3) · PITCH-DATA (3: quantise, smooth, invert
contour) · SYNTHESIS (4: wavetable ×3, sound packet) · FAUST (effect, raw process).

**PVOC menu:** DOMAIN I/O (analyse, resynthesise) · PITCH & TIME (time stretch) · SPECTRAL
(28 items) · SPECTRAL PITCH (8) · MORPH (2) · COMBINE (6, spectral) · FORMANTS (vocoder).

**Generate menu:** 14 generators (waveform, noise, silence, spectral band, chord, click
track, impulse train, nested oscillator, spline synth, chaotic/Chirikov, additive synth,
wave-packet synth, fractal synth, Duffing oscillator, multisynth) + FAUST generator.

**Node-patch mode:** the one worked screenshot ("Talking horn") shows SOURCE → PVOC
ANALYSE → VOCODER (CROSS-SYNTH) → PVOC RESYNTHESISE → OUTPUT, wired explicitly, with a
visible theme switcher offering several UI paradigms (patch/GEM, spectrogram, 3D, C64-style
waveform, patch/CRT, band-pass-filter GEM, keyboard GEM) — the node view is one of several
front-ends over the same catalog, not the only one.

## 2. The inherent grouping logic

**a) Domain is a hard, top-level split — expressed as separate menus, not a filter.**
Process (time-domain audio) and PVOC (spectral/`.ana`-domain) are two different menu bars
entirely, not two branches under one tree. That forces the domain decision ("am I in the
audio world or the spectral world?") *before* the user ever sees a process name. We make
the same domain distinction internally (`category: pvoc | time` in every `ProcessDef`,
`src/model/cdp/catalog.rs`) but currently flatten it into one browsable list — the domain
split exists in our data model but isn't surfaced as a first-class navigation axis in the
UI the way it is for them.

**b) Within a domain, grouping is by *sonic function*, not by implementation.** ENVELOPE
unifies CDP's `envel`, `tremolo`, and `tremenv` binaries — three unrelated binaries — purely
because a musician reaches for all three when thinking "shape the amplitude over time."
WAVESET DISTORTION unifies `distort`, `distshift`, `distrep`, `distortt`, `distmore` (five
binaries) because they all operate in the waveset/half-cycle domain, regardless of which
specific tool implements a given effect. This is the opposite of grouping by binary name,
which is exactly what raw CDP documentation (and our own `subcategory` values like
`specfnu`, `psow`, `strange`) does by default — those are proper-noun binary names that
mean nothing to a newcomer. **This is the single biggest thing to borrow**: our current
subcategory picker groups by which CDP program happens to implement something, not by what
the effect sounds like or is for.

**c) Buckets are kept narrow and named for what's inside them — no undifferentiated
catch-alls.** The biggest CDP-WASM-SUITE Process bucket (WAVESET DISTORTION, 20 items) is
still a *coherent* set — everything in it really is a waveset operation. When a natural
catch-all threatens to form (raw CDP's `texture`/`grain`/`psow`/`extend` universe of
"stochastic and structural sound-transformation tools" is enormous), they split it into
*four* separate, purpose-named groups instead of one junk drawer: GRANULAR (arbitrary-onset
grain ops: `grain`, `hover`), PITCH-SYNC GRAINS (`psow`'s fixed-pitch-period FOF grains — a
technically distinct concept from GRANULAR, kept separate on purpose), EXTEND & SEGMENT
(`extend`, `repeater`, `bounce`, `motor` — making a sound longer/shorter or resequencing its
segments), and TEXTURE narrowly (just the `texture` binary's stochastic multi-voice
composition-from-a-timbre-bank — not a catch-all name despite sounding like one).
  **This maps directly onto a real problem in our own catalog.** Our `texture` subcategory
  currently holds **63 processes** — nearly a fifth of the entire 322-entry catalog — as one
  undifferentiated alphabetical list in the CDP browser's subcategory picker (`ui/app.rs`,
  the `subcategory` filter around `app.rs:3856`/`3882`). It mixes true stochastic texture
  synthesis (`distmark`, `envspeak`, `cantor`, `brownian`, `sorter`), arbitrary-onset
  granular ops (`grain`, `hover`, `hover2`, `modify brassage/sausage`), pitch-synchronous FOF
  grain ops (`psow`), and pure structural extend/resequence ops (`extend`, `repeater`,
  `bounce`, `motor`) into one 63-item pile with no further structure. This is precisely the
  shape of bucket CDP-WASM-SUITE's design goes out of its way to avoid.

**d) Groups aren't strictly a tree — a function can appear in more than one place when
that's what a user would actually look for.** "Freeze / sustain" appears in EXTEND & SEGMENT
*and* "Freeze grain (sustain)" appears again in PITCH-SYNC GRAINS — same underlying idea,
cross-listed because a user thinking "make it longer" and a user thinking "granular tools"
would both reasonably look for it in their own home group. Worth adopting deliberately
rather than treating our subcategory assignment as a single mandatory value per process.

**e) GENERATE is split off structurally, not functionally** — it's a separate menu because
its members take zero audio input, a genuinely different UI affordance (no file picker
needed) rather than a different "kind of sound." FAUST sits at the *bottom* of three
different menus as a visually separate "escape hatch" group — a plain-program/arbitrary-DSP
option kept below the curated, guaranteed-to-work catalog above it, signaling "expert path,
no guardrails" purely through position and separation, not through any label saying so.

## 3. Naming conventions extracted from their titles

1. Lead with the **sonic effect**, not the binary or mechanism. Drop `Distort`, `Blur`,
   `Focus`, `Hilite`, `Envel`, `Modify`, `Repitch`, `Psow`, `Specfnu`, `Strange`, `Quirk`,
   `Verges` etc. as a leading word — none of it means anything to a first-time user, and
   CDP-WASM-SUITE never uses a raw binary name as a title except where the binary name
   already reads as plain English (`Reverb`, `Gate`, `Filter`, `Delay`, `Clip`, `Tremolo`).
2. **Parenthetical for mode/variant**, not a numbered suffix or a repeated stem: `Octave up
   (keep formants)`, `Delay / resonance`. We currently do this too in places (`Filter
   Sweeping Band-Pass Filter`) but inconsistently — many entries repeat the binary-name stem
   as the "title" and bury the actual distinguishing variant in a param, or vice versa.
3. **Waveset-domain ops get a "Waveset " prefix**, not the binary name — mirrors their own
   WAVESET DISTORTION group identity.
4. **Grain ops get "Grain"/plain-effect naming**, never the binary name (`psow`, `grain`,
   `grainex`, `motor`, `hover` all disappear as prefixes).
5. Keep **domain words that are actually meaningful to a musician** (`Spectral`, `Formant`,
   `Envelope`, `Pitch`) — these aren't jargon, they're the vocabulary of the effect itself.
6. **Two-input operations are named for the relationship, not the binary**: `Spectral
   cross`, `Spectral mean`, not `Combine Cross`/`Combine Mean`.

## 4. Proposed new top-level taxonomy for tui-wave

Replacing the current `category (pvoc|time)` + 18 raw `subcategory` strings with named
groups mirroring CDP-WASM-SUITE, adapted to a single unified catalog (we show one browsable
list rather than separate Process/PVOC/Generate menus — the group name itself carries the
domain information instead of a separate menu bar):

| New group | Replaces our subcategory/ies | Notes |
|---|---|---|
| **Control** | (new — not a process group) | Not a rename target; see `CDP-node-workflow-plan.md` for the breakpoint-envelope-as-generic-control-input idea this implies. |
| **Pitch & Time** | parts of `amplitude`, `time` | Gain, Stack, Speed/Transpose — small, high-traffic group. |
| **Filter & Dynamics** | `filter` (whole) + clip mode 1/2 from `distort` | |
| **Envelope** | `envelope` (whole) + tremolo/tremenv from `modulation` | |
| **Delay & Reverb** | `delay` (whole) + `fastconv` (moved out of `filter`) | |
| **Waveset Distortion** | most of `distort` | |
| **Granular** | granular half of `texture` (`grain`, `hover`, `hover2`, `modify brassage/granulate/pitchshift/scramble/timestretch`, `modify sausage`) | Split out of the old 63-item `texture` bucket. |
| **Pitch-Sync Grains** | `psow`-based half of `texture`, plus `psow` items from `pitch`/`combine`/`space` | Kept separate from Granular, matching their FOF-vs-arbitrary-grain distinction. |
| **Extend & Segment** | `segment` (whole) + structural half of `texture` (`extend`, `repeater`, `bounce`, `motor`) | |
| **Texture** | narrow residual of `texture` (`distmark`, `envspeak`, `cantor`, `brownian`, `sorter`, `scramble`, `shifter`, `splinter`, `stutter`, rotor family) | Deliberately *not* a catch-all — see §2c. |
| **Combine** | time-domain half of `combine` (`subtract`) | |
| **Spatialisation** | `space` (whole) + `channels` | |
| **Synthesis** | `synthesis` (whole) | |
| **Spectral** | `spectrum` (whole) + pvoc-flavored half of `time` | The big PVOC-menu bucket. |
| **Spectral Pitch** | most of `pitch` (spectral-domain pitch ops) | |
| **Pitch-Data** | `pitch curve` (whole, already a near-exact match) | |
| **Morph** | morph items from `combine` | |
| **Formants** | `formants` (whole) + formant items from `combine`/`pitch` | |
| **Combine (Spectral)** | spectral half of `combine` | Distinguish from time-domain Combine above (their PVOC menu has its own separate Combine group). |
| **Utility** | `utility` (whole) | No CDP-WASM-SUITE equivalent; kept as our own residual. |

## 5. Two corrections found while cross-referencing (update to `CDP-WASM-SUITE-gaps.md`)

- **"Fold into range" is probably already covered**, better than the `specfold` guess in
  the gaps file: `focus_fold` ("Focus Fold") — *"Transposes the frequency spectrum to a set
  range"* — is a closer semantic match than `specfold`'s fold mode. Treat as covered
  (rename candidate below), not a gap.
- **"Nested oscillator" is very likely already covered**: `multiosc` ("Multiosc Four Op
  FM"), a real 4-operator FM stack we already wrap, is described by CDP8's own
  `docs/current-notes.txt` as "Oscillation of oscillation [...] of oscillation of
  oscillation" — close to a verbatim match for "nested oscillator." Treat as covered
  (rename candidate below), not a gap.

## 6. Full rename table

Every one of the 322 catalog entries, grouped by proposed new group. `(?)` marks a
lower-confidence guess (usually where our own `short_description` is itself ambiguous, or
where CDP-WASM-SUITE's item could plausibly map to more than one of our entries — noted
inline). Keys are cited for traceability back to `catalog.toml`/`catalog_extra.toml`.

### Control
No renamed processes — see §4 and the node-workflow plan for what this group implies
architecturally (a generic breakpoint-curve control input, not a specific process).

### Pitch & Time

| Key | Current title | Proposed title |
|---|---|---|
| `modify_loudness_1` | Modify Gain | Gain |
| `modify_stack` | Modify Stack | Stack (Harmoniser) |
| `modify_speed_2` | Modify Speed in Semitones | Transpose (Speed) |
| `modify_speed_5` | Modify Accelerate/Decelerate | Speed Ramp |
| `strans_multi_1` | Strans Speed Change | Speed Change |
| `strans_multi_3` | Strans Speed Ramp | Speed Ramp (Smooth) |
| `strans_multi_2` | Strans Pitch Transpose | Transpose (No Time Change) |
| `strans_multi_4` | Strans Vibrato | Vibrato |

### Filter & Dynamics

| Key | Current title | Proposed title |
|---|---|---|
| `filter_lohi_1` | Filter Low/High Pass | Low/High-Pass Filter |
| `gate_gate_1` | Gate (Silence) | Noise Gate |
| `gate_gate_2` | Gate (Trim) | Gate (Remove Gaps) |
| `clip_clip_2` | Clip Fraction | Clip Half-Waves *(mode 2 — see gaps file; plain level-clip mode 1 is a real gap)* |
| `filter_bank_1` | Filter Harmonic Series | Harmonic Filter Bank |
| `filter_bank_5` | Filter Linear | Filter Bank (Linear Spacing) |
| `filter_bank_2` | Filter Odd Harmonics | Filter Bank (Odd Harmonics) |
| `filter_bank_6` | Filter Pitched Intervals | Filter Bank (Pitched Intervals) |
| `filter_sweeping_2` | Filter Sweeping Band-Pass Filter | Sweeping Band-Pass Filter |
| `filter_sweeping_4` | Filter Sweeping High-Pass Filter | Sweeping High-Pass Filter |
| `filter_sweeping_3` | Filter Sweeping Low-Pass Filter | Sweeping Low-Pass Filter |
| `filter_sweeping_1` | Filter Sweeping Notch Filter | Sweeping Notch Filter |
| `filter_phasing_1` | Filter Allpass Filter | Phaser (Allpass) |
| `filter_phasing_2` | Filter Phasing Effect | Phaser |
| `modify_shudder` | Modify Shudder | Shudder |
| `pitch_pick_5` | Pitch Retain Harmonic Series Plus Linear Displacement | Filter Bank (Harmonic + Offset) *(?)* |
| `pitch_pick_4` | Pitch Retain Linear Steps | Filter Bank (Linear Steps) *(?)* |

### Envelope

| Key | Current title | Proposed title |
|---|---|---|
| `envel_swell` | Envel Swell | Swell |
| `envel_attack_1` | Envel Emphasise Attack (At Gate) | Emphasise Attack (At Gate) |
| `envel_attack_4` | Envel Emphasise Attack (At Peak) | Emphasise Attack (At Peak) |
| `envel_attack_2` | Envel Emphasise Attack (Near Time) | Emphasise Attack (Near Time) |
| `envel_dovetail_1` | Envel Dovetail | Fade In/Out (Dovetail) |
| `envel_dovetail_2` | Envel Dovetail (Steep) | Fade In/Out (Dovetail, Steep) |
| `envel_curtail_3` | Envel Curtail | Fade To Silence |
| `envel_curtail_1` | Envel Curtail (Fade Between Times) | Fade To Silence (Between Times) |
| `envel_curtail_2` | Envel Curtail (Fade From Start Time) | Fade To Silence (From Start Time) |
| `envel_warp_4` | Envel Attenuate Envelope | Attenuate Envelope |
| `envel_warp_3` | Envel Exaggerate Envelope | Exaggerate Envelope |
| `envel_warp_12` | Envel Expand Envelope | Expand Envelope (Toward Threshold) |
| `envel_warp_7` | Envel Flatten Envelope | Flatten Envelope |
| `envel_warp_9` | Envel Invert Envelope | Invert Envelope |
| `envel_warp_5` | Envel Lift Envelope | Lift Envelope |
| `envel_warp_10` | Envel Limit Envelope | Limit Envelope |
| `envel_warp_1` | Envel Normalise Envelope | Normalise Envelope |
| `envel_warp_2` | Envel Reverse Envelope | Reverse Envelope |
| `envel_impose_1` | Envel Impose Envelope From Sound | Impose Envelope From Sound |
| `envel_replace_1` | Envel Replace Envelope / Envel Replace Envelope From Sound *(duplicate key, two catalog rows)* | Replace Envelope / Replace Envelope From Sound |
| `envel_pluck` | Envel Pluck Start | Pluck Attack |
| `flatten_flatten` | Flatten | Flatten Levels (Syllables) |
| `spike_spike` | Spike At Peak | Envelope Spike At Peak |
| `topantail2_topantail` | Topantail2 Trim Silent Ends | Trim Silent Ends |
| `envel_tremolo_1` | Envel Tremolo | Tremolo (Linear, Simple) |
| `tremenv_tremenv` | Tremenv Tremolo Envelope | Tremolo (Envelope) |
| `tremolo_tremolo_1` | Tremolo (Linear) | Tremolo |
| `tremolo_tremolo_2` | Tremolo (Logarithmic) | Tremolo (Narrowing) *(?, see gaps file — real distinguishing param is `FINENESS`, not strictly the log/linear mode; verify before committing to this exact pairing)* |

### Delay & Reverb

| Key | Current title | Proposed title |
|---|---|---|
| `newdelay_newdelay` | Newdelay Pitched Delay | Tuned Delay |
| `modify_revecho_2` | Modify Delay with Modulation | Delay / Resonance *(?)* |
| `fastconv_fastconv` | Fastconv Convolve | Convolution Reverb *(moved here from Filter)* |
| `reverb` | Reverb (Comb/Allpass) | Reverb |
| `rmverb` | Rmverb Reverb | Room Reverb |
| `sfecho_echo` | Sfecho Echo | Simple Echo |
| `tapdelay_tapdelay` | Tap Delay | Tap Delay *(already fine)* |
| `cascade_cascade_1` | Cascade Echoes | Cascading Echoes |

### Waveset Distortion

| Key | Current title | Proposed title |
|---|---|---|
| `distort_average` | Distort Average | Waveset Average |
| `distort_delete_2` | Distort Delete | Waveset Delete |
| `distort_divide` | Distort Divide | Waveset Divide |
| `distort_fractal` | Distort Fractal | Waveset Fractal |
| `distort_interact_2` | Distort Impose | Waveset Impose (2 Sounds) |
| `distort_interact_1` | Distort Interleave | Waveset Interleave (2 Sounds) |
| `distort_interpolate` | Distort Interpolate | Waveset Interpolate |
| `distort_multiply` | Distort Multiply | Waveset Multiply |
| `distort_omit` | Distort Omit | Waveset Omit |
| `distort_repeat` | Distort Repeat | Waveset Repeat |
| `distort_replace` | Distort Replace | Waveset Replace |
| `distort_reform_6` | Distort Click | Waveset Reform (Click) |
| `distort_reform_7` | Distort Sine | Waveset Reform (Sine) |
| `distort_reform_2` | Distort Square | Waveset Reform (Square) |
| `distort_reform_4` | Distort Triangle | Waveset Reform (Triangle) |
| `distmore_double` | Distmore Waveset Double | Waveset Double |
| `distortt_repeat` | Distortt Waveset Group Repeat | Waveset Group Repeat |
| `distrep_distrep_2` | Distrep Waveset Repeat (No Stretch) | Waveset Repeat (No Stretch) |
| `distrep_distrep_1` | Distrep Waveset Repeat (Stretch) | Waveset Repeat (With Stretch) |
| `distshift_distshift_1` | Distshift Waveset Shift | Half-Cycle Shift |
| `distshift_distshift_2` | Distshift Waveset Swap | Half-Cycle Swap |
| `fractal_wave_1` | Fractal Distort | Fractal Distort (Time-Varying Pitch) |
| `modify_radical_4` | Modify Bit Crush | Bit Crush |
| `modify_radical_6` | Modify Cross Modulation | Cross Modulation |
| `modify_radical_1` | Modify Reverse | Reverse (Radical) *(?, distinguish from the native Reverse command — likely a distinct block/channel variant, verify before renaming)* |
| `modify_radical_5` | Modify Ring Modulation | Ring Modulation |
| `quirk_quirk_1` | Quirk Power Factor | Power Distortion |

### Granular

| Key | Current title | Proposed title |
|---|---|---|
| `grain_duplicate` | Grain Duplicate Grains | Duplicate Grains |
| `grain_omit` | Grain Omit Grains | Omit Grains |
| `grain_repitch_1` | Grain Repitch (Cycle) | Granular Pitch-Shift (Cycle) |
| `grain_repitch_2` | Grain Repitch (Repeat) | Granular Pitch-Shift (Repeat) |
| `grain_reposition` | Grain Reposition | Reposition Grains |
| `grain_rerhythm_1` | Grain Rerhythm (Cycle) | Grain Time-Warp (Cycle) |
| `grain_rerhythm_2` | Grain Rerhythm (Repeat) | Grain Time-Warp (Repeat) |
| `grain_reverse` | Grain Reverse Grain Order | Reverse Grain Order |
| `grain_timewarp` | Grain Timewarp | Grain Time-Warp (Spacing Only) |
| `grainex_extend` | Grainex Extend Grain Area | Extend Grain Area |
| `hover_hover` | Hover | Hover (Zigzag Read) |
| `hover2_hover2` | Hover2 Hover (Mirrored) | Hover (Mirrored) |
| `modify_brassage_6` | Modify Brassage | Granulate (Brassage) |
| `modify_brassage_5` | Modify Granulate | Granulate (Surface) |
| `modify_brassage_1` | Modify Pitch Shift | Granular Pitch Shift (Brassage) |
| `modify_brassage_4` | Modify Scramble | Reorder Grains (Brassage) |
| `modify_brassage_2` | Modify Time Stretch | Granular Time Stretch |
| `modify_sausage` | Modify Multi-Brassage | Granulate (Multi-Source) |

### Pitch-Sync Grains

| Key | Current title | Proposed title |
|---|---|---|
| `psow_stretch` | Psow Stretch | Pitch-Sync Stretch |
| `psow_strtrans` | Psow Stretch And Transpose | Pitch-Sync Stretch + Transpose |
| `psow_dupl` | Psow Duplicate Grains | Pitch-Sync Duplicate |
| `psow_sustain` | Psow Sustain Grain | Freeze Grain (Sustain) |
| `psow_sustain2` | Psow Sustain Grain (By Time Range) | Freeze Grain (Sustain, By Time Range) |
| `psow_delete` | Psow Delete Grains | Delete Pitch-Sync Grains |
| `psow_grab` | Psow Grab Grain | Grab Pitch-Sync Grain |
| `psow_interp` | Psow Interpolate Grains | Interpolate Pitch-Sync Grains |
| `psow_cutatgrain_1` | Psow Cut At Grain (Keep Before) | Cut At Grain (Keep Before) |
| `psow_cutatgrain_2` | Psow Cut At Grain (Keep After) | Cut At Grain (Keep After) |
| `psow_impose` | Psow Impose Grains On Sound | Impose Grains On Sound |
| `psow_interleave` | Psow Interleave Grains | Interleave Grains |
| `psow_replace` | Psow Replace Grains | Replace Grains |
| `psow_features_1` | Psow Impose Vocal Features (Transpose+Timewarp) | Impose Vocal Features (Transpose + Timewarp) |
| `psow_features_2` | Psow Impose Vocal Features (Transpose+Lower Pitch) | Impose Vocal Features (Transpose + Lower Pitch) |
| `psow_reinforce_1` | Psow Reinforce Harmonics | Reinforce Harmonics (Grains) |
| `psow_reinforce_2` | Psow Reinforce Inharmonic Partials | Reinforce Inharmonic Partials (Grains) |
| `psow_split` | Psow Split Grains | Split Grains (Subharmonic + Transposed) |
| `psow_space` | Psow Space Grains | Spread Grains In Stereo |

### Extend & Segment

| Key | Current title | Proposed title |
|---|---|---|
| `extend_loop_1` | Extend Loop | Loop Segment |
| `extend_iterate_1` | Extend Iterate | Iterate (Fluid) |
| `extend_doublets` | Extend Repeat Segments | Doublets |
| `extend_zigzag_1` | Extend Zigzag | Zigzag |
| `extend_drunk_2` | Extend Drunk | Drunk Walk |
| `extend_drunk_1` | Extend Very Drunk | Drunk Walk (No Sober Moments) |
| `extend_baktobak` | Extend Back to Back | Back-To-Back |
| `extend_scramble_1` | Extend Scramble | Scramble Segments |
| `repeater_repeater_1` | Repeater (Delay) | Repeat At Times (Delay Spacing) |
| `repeater_repeater_2` | Repeater (Offset) | Repeat At Times (Gap Spacing) |
| `repeater_repeater_3` | Repeater (Dimming) | Bouncing Repeat *(overlaps `bounce_bounce` below — both are plausible matches, kept distinct rather than forced)* |
| `bounce_bounce` | Bounce Bouncing Ball | Bouncing Ball Repeat |
| `motor_motor_2` | Motor (Sliced Source) | Respeed Events |
| `motor_motor_5` | Motor (Sliced Source, Advance Only) | Respeed Events (Advance Only) |
| `motor_motor_8` | Motor (Sliced Source, Advance Or Regress Only) | Respeed Events (Advance Or Regress) |
| `constrict_constrict` | Constrict Silence | Shorten Silent Gaps |
| `distcut_distcut_1` | Distcut Cut Into Wavecycle Groups | Cut Into Waveset Groups |
| `prefix_silence` | Prefix Silence | Add Silence (Start) |
| `silend_silend_1` | Silend Append Silence | Add Silence (End) |
| `sfedit_join` | Sfedit Join | Join Sounds End-To-End |
| `sfedit_excise_1` | Sfedit Remove | Remove Section |
| `sfedit_cut_1` | Sfedit Trim | Trim To Length |
| `retime_retime_13` | Retime Move Peak To Time | Move Peak To Time |
| `dvdwind_dvdwind` | DVD Wind | Fast-Wind Skim (Read-Skip-Read) |

### Texture (narrow — stochastic/structural, no clean CDP-WASM-SUITE counterpart)

| Key | Current title | Proposed title |
|---|---|---|
| `brownian_motion_1` | Brownian Motion (Sampled) | Brownian Motion (Sampled Events) |
| `brownian_motion_2` | Brownian Motion (Transposed) | Brownian Motion (Transposed Copies) |
| `cantor_set_1` | Cantor Gradual Hole (Percentage) | Gradual Hole (By Percentage) |
| `cantor_set_3` | Cantor Gradual Hole (Vibrato Layers) | Gradual Hole (Vibrato Layers) |
| `distmark_distmark_1` | Distmark Distort At Marks | Distort At Marks |
| `distmark_distmark_2` | Distmark Distort At Marks (Alternate Blocks) | Distort At Marks (Alternate Blocks) |
| `envspeak_envspeak_1` | Envspeak Envelope Repeat | Repeat Syllables |
| `envspeak_envspeak_2` | Envspeak Envelope Reverse Repeat | Repeat Syllables (Reversed) |
| `envspeak_envspeak_5` | Envspeak Envelope Bounce Inwards | Repeat Syllables (Bounce Inwards) |
| `envspeak_envspeak_6` | Envspeak Envelope Bounce Outwards | Repeat Syllables (Bounce Outwards) |
| `scramble_scramble_10` | Scramble Reorder by Decreasing Level | Reorder By Level (Loud First) |
| `scramble_scramble_9` | Scramble Reorder by Increasing Level | Reorder By Level (Quiet First) |
| `shifter_shifter_1` | Shifter | Shifting Repetition Cycles |
| `sorter_sorter_1` | Sorter Sort To Crescendo | Sort Elements (Crescendo) |
| `sorter_sorter_2` | Sorter Sort To Decrescendo | Sort Elements (Decrescendo) |
| `sorter_sorter_3` | Sorter Sort To Accelerando | Sort Elements (Accelerando) |
| `sorter_sorter_4` | Sorter Sort To Ritardando | Sort Elements (Ritardando) |
| `splinter_splinter_1` | Splinter (Lead In, Pitched) | Pitched Splinter Lead-In |
| `stutter_stutter` | Stutter | Stutter (Random Order) |
| `frfractal_fractal` | Frfractal Fractalize | Fractalise (Self-Layered) |
| `rotor_rotor_1` | Rotor (Grouped Timing) | Evolving Note-Sets (Grouped) |
| `rotor_rotor_2` | Rotor (Sequential Timing) | Evolving Note-Sets (Sequential) |
| `rotor_rotor_3` | Rotor (Overlaid Timing) | Evolving Note-Sets (Overlaid) |

### Combine

| Key | Current title | Proposed title |
|---|---|---|
| `subtract_subtract` | Subtract | Subtract |

*(This is also where a new native "Mix two sounds" feature would belong — see gaps file.)*

### Spatialisation

| Key | Current title | Proposed title |
|---|---|---|
| `modify_space_1` | Modify Pan | Pan (Mono → Stereo) |
| `modify_space_2` | Modify Mirror Stereo Position | Mirror Stereo Position |
| `modify_space_4` | Modify Narrow Stereo Image | Narrow/Widen Stereo Image |
| `tostereo_tostereo` | Tostereo Diverge To/From Stereo | Converge/Diverge Mono ↔ Stereo |
| `chanphase_chanphase` | Chanphase Invert Channel Phase | Invert Channel Phase |

### Synthesis

| Key | Current title | Proposed title |
|---|---|---|
| `synth_wave_1` | Synth Sine Wave | Waveform (Sine) |
| `synth_wave_2` | Synth Square Wave | Waveform (Square) |
| `synth_wave_3` | Synth Triangle Wave | Waveform (Triangle) |
| `synth_wave_4` | Synth Ramp Wave | Waveform (Ramp) |
| `synth_noise` | Synth White Noise | White Noise |
| `synth_spectra` | Synth Spectral Band | Spectral Band |
| `synth_chord_1` | Synth Chord (MIDI) | Chord (By MIDI) |
| `synth_chord_2` | Synth Chord (Frequency) | Chord (By Frequency) |
| `clicknew_clicks` | Clicknew Click Track | Click Track |
| `impulse_impulse` | Impulse Stream | Impulse Train |
| `fractal_wave_2` | Fractal Wavecycle Generator | Fractal Synth |
| `synspline_synspline` | Synspline Random Overtones | Spline Synth (Random Overtones) |
| `multiosc_multiosc_3` | Multiosc Four Op FM | Nested Oscillator (4-Op FM) *(see §5 correction)* |
| `synfilt_synfilt_1` | Synfilt Synth Filtered Noise (Single Pitch) | Synth Filtered Noise (Pitched) |
| `waveform_make_1` | Waveform Make Wavetable (By Cycle Count) | Make Wavetable (By Cycle Count) |
| `waveform_make_2` | Waveform Make Wavetable (By Duration) | Make Wavetable (By Duration) |

### Spectral

| Key | Current title | Proposed title |
|---|---|---|
| `blur_blur` | Blur | Spectral Blur |
| `blur_avrg` | Blur Average | Spectral Average |
| `blur_noise` | Blur Noise | Spectral Noise |
| `blur_scatter` | Blur Thin Randomly | Spectral Scatter |
| `blur_suppress` | Blur Suppress | Suppress Partials |
| `blur_weave` | Blur Weave | Weave Windows |
| `blur_spread` | Blur Enveloped Noise | Spread Peaks (Enveloped Noise) |
| `blur_drunk` | Blur Drunk | Spectral Drunk Walk |
| `blur_chorus_5` | Blur Chorus | Spectral Chorus |
| `caltrain_caltrain` | Caltrain Spectral Train Blur | Spectral Blur (Protect Bass) |
| `focus_focus` | Focus | Focus On Peaks |
| `focus_exag` | Focus Exaggerate | Exaggerate Contour |
| `focus_fold` | Focus Fold | Fold Into Range *(see §5 correction)* |
| `focus_accu` | Focus Accumulate | Accumulate |
| `focus_hold` | Focus Hold | Hold Spectrum |
| `focus_step` | Focus Stepped Freeze | Step-Freeze Spectrum (Regular Intervals) |
| `focus_freeze_1` | Focus Freeze (Amplitude) | Freeze Spectrum (Amplitude Only) |
| `focus_freeze_2` | Focus Freeze (Frequency) | Freeze Spectrum (Frequency Only) |
| `focus_freeze_3` | Focus Freeze (Amplitude & Frequency) | Freeze Spectrum (Amp & Freq) |
| `hilite_band` | Hilite Band | Split-Band Gain |
| `hilite_pluck` | Hilite Emphasise Changes | Emphasise Changes |
| `hilite_trace_1` | Hilite Trace | Trace Partials |
| `hilite_arpeg_1` | Hilite Arpeggiate (On) | Arpeggiate Spectrum (Band Only) |
| `hilite_arpeg_2` | Hilite Arpeggiate (Boost) | Arpeggiate Spectrum (Boost Band) |
| `hilite_arpeg_5` | Hilite Arpeggiate (Below Band Only) | Arpeggiate Spectrum (Below Band) |
| `selfsim_selfsim` | Selfsim Self-Similarity | Spectral Self-Similarity |
| `spec_grab` | Spec Grab Analysis Window | Grab Static Spectrum Window |
| `spec_magnify` | Spec Freeze | Freeze Spectrum (Magnify Window) |
| `spec_gate` | Spec Spectral Gate | Spectral Gate |
| `spec_cut` | Spec Trim | Trim (Frequency Domain) |
| `specfold_specfold_3` | Specfold Randomise | Randomise Spectrum |
| `strange_invert_1` | Strange Invert | Invert Spectral Envelope |
| `stretch_spectrum_1` | Stretch Spectrum Above | Spectral Stretch (Above Point) |
| `stretch_spectrum_2` | Stretch Spectrum Below | Spectral Stretch (Below Point) |
| `stretch_time_1` | Stretch Time Stretch (Spectral) | Time Stretch |
| `spectstr_stretch` | Spectstr Stretch | Time Stretch (Alt. Method) |
| `superaccu_superaccu_1` | Superaccu Spectral Hold | Step-Freeze Spectrum (Sustain Until Louder) |
| `superaccu_superaccu_2` | Superaccu Spectral Hold (Tempered) | Step-Freeze Spectrum (Tempered Scale) |
| `analjoin_join` | Analjoin Join | Join Sounds (Frequency Domain) |
| `spec_gain` | Spec Gain | Spectral Gain |

### Spectral Pitch

| Key | Current title | Proposed title |
|---|---|---|
| `repitch_transpose_1` | Repitch Transpose Spectrum (Frequency Ratio) | Transpose Spectrum (Ratio) |
| `repitch_transpose_2` | Repitch Transpose Spectrum (Octaves) | Transpose Spectrum (Octaves) |
| `repitch_transpose_3` | Repitch Transpose Spectrum (Semitones) / Repitch Pitch Shift *(duplicate key)* | Transpose Spectrum (Semitones) / Pitch Shift |
| `repitch_transposef_1` | Repitch Transpose Spectrum, Keep Envelope (Frequency Ratio) | Transpose Spectrum, Keep Formants (Ratio) |
| `repitch_transposef_2` | Repitch Transpose Spectrum, Keep Envelope (Octaves) | Transpose Spectrum, Keep Formants (Octaves) |
| `repitch_transposef_3` | Repitch Transpose Spectrum, Keep Envelope (Semitones) / Repitch Pitch Shift Retaining Formants | Transpose Spectrum, Keep Formants (Semitones) / Pitch Shift (Keep Formants) |
| `pitch_octmove_1` | Pitch Octave Move (Up) | Octave Up (Keep Formants) |
| `pitch_octmove_2` | Pitch Octave Move (Down) | Octave Down (Keep Formants) |
| `pitch_octmove_3` | Pitch Octave Move (Down, Bass-Reinforced) | Octave Down (Keep Formants, Bass-Reinforced) |
| `pitch_transp_1` | Pitch Octave Transpose Above | Octave Transpose (Above Split) |
| `pitch_transp_2` | Pitch Octave Transpose Below | Octave Transpose (Below Split) |
| `pitch_transp_3` | Pitch Octave Transpose Above & Below | Octave Transpose (Above & Below Split) |
| `pitch_transp_4` | Pitch Transpose Above | Transpose Spectrum (Above Split) |
| `pitch_transp_5` | Pitch Transpose Below Split (Down) | Transpose Spectrum (Below Split) |
| `pitch_transp_6` | Pitch Transpose Above And Below Split | Transpose Spectrum (Above & Below Split) |
| `pitch_pick_1` | Pitch Pick Harmonic Partials | Pick Harmonics |
| `pitch_pick_2` | Pitch Pick Octave Partials | Pick Harmonics (Octaves Only) |
| `pitch_pick_3` | Pitch Pick Odd Harmonic Partials | Pick Harmonics (Odd Only) |
| `pitch_tune_1` | Pitch Tune / Pitch Tune To Pitch Template (Hz) *(duplicate key)* | Tune To Pitch / Tune To Pitch Template (Hz) |
| `pitch_tune_2` | Pitch Tune To Pitch Template (MIDI) | Tune To Pitch Template (MIDI) |
| `pitch_altharms_1` | Pitch Delete Alternate Harmonics (Odd) | Delete Alternate Harmonics (Odd) |
| `pitch_altharms_2` | Pitch Delete Alternate Harmonics (Even) | Delete Alternate Harmonics (Even) |
| `pitch_chord_chord` | Pitch Chord From Sound | Spectral Chord (From Sound) |
| `pitch_chordf_chordf` | Pitch Chord From Spectrum | Spectral Chord (From Spectrum) |
| `specfnu_specfnu_19` | Specfnu Randomise Partials | Randomise Partials (Keep Formants) |
| `strange_shift_4` | Strange Frequency Shift | Frequency Shift (Linear) |
| `strange_glis_3` | Strange Glissando | Glissando (Keep Formants) |
| `strange_waver_1` | Strange Waver | Waver (Harmonic/Inharmonic) |
| `strange_glis_1` | Strange Shepard Tone | Shepard Tone (Keep Formants) |
| `strange_glis_2` | Strange Inharmonic Glissandos | Inharmonic Glissando (Keep Formants) |
| `verges_verges` | Verges | Brief Gliss Flickers |

### Pitch-Data

| Key | Current title | Proposed title |
|---|---|---|
| `repitch_quantise_1` | Repitch Quantise | Quantise Pitch (Autotune) |
| `repitch_smooth_1` | Repitch Smooth | Smooth Pitch (De-Vibrato) |
| `repitch_approx_1` | Repitch Approximate | Randomise Pitch Curve |
| `repitch_randomise_1` | Repitch Randomise | Randomise Pitch Curve (Around Contour) |
| `repitch_exag_1` | Repitch Exaggerate (Range) | Exaggerate Pitch Curve (Range) |
| `repitch_exag_3` | Repitch Exaggerate (Contour) | Exaggerate Pitch Curve (Contour) |
| `repitch_exag_5` | Repitch Exaggerate (Range + Contour) | Exaggerate Pitch Curve (Range + Contour) |
| `repitch_interp_1` | Repitch Interpolate (Glide) | Smooth Pitch Curve Gaps (Glide) |
| `repitch_interp_2` | Repitch Interpolate (Sustain) | Smooth Pitch Curve Gaps (Sustain) |
| `repitch_insertsil_1` | Repitch Insert Silence (Times) | Insert Silence In Pitch Curve (By Time) |
| `repitch_insertsil_2` | Repitch Insert Silence (Sample Count) | Insert Silence In Pitch Curve (By Samples) |
| `repitch_insertzeros_1` | Repitch Insert Zeros (Times) | Mark Pitch Curve Unpitched (By Time) |
| `repitch_insertzeros_2` | Repitch Insert Zeros (Sample Count) | Mark Pitch Curve Unpitched (By Samples) |
| `repitch_noisetosil` | Repitch Noise To Silence | Noise To Silence (Pitch Curve) |
| `repitch_pitchtosil` | Repitch Pitch To Silence | Pitch To Silence (Pitch Curve) |
| `repitch_pchshift` | Repitch Pitch Shift | Shift Pitch Curve (Semitones) |
| `repitch_vibrato_1` | Repitch Vibrato | Add Vibrato (Pitch Curve) |

*(Plus the confirmed gap, `repitch invert` → "Invert Pitch Contour" — see gaps file.)*

### Morph

| Key | Current title | Proposed title |
|---|---|---|
| `morph_morph_1` | Morph | Spectral Morph |
| `morph_bridge_1` | Morph Simple | Spectral Bridge (Simple) *(?)* |
| `morph_bridge_2` | Morph Minimum Gain | Spectral Bridge (Lowest Gain) *(?)* |
| `morph_bridge_3` | Morph Follow Gain | Spectral Bridge (Follow Gain) *(?)* |
| `morph_glide` | Morph Freeze Morph | Spectral Bridge (Frozen Points) *(?, best-guess only — `bridge` vs `glide` submode mapping to CDP-WASM-SUITE's single "Spectral bridge"/"Spectral morph" pair wasn't independently confirmed against the real `morph` binary's usage text; worth a follow-up `./cdp/morph` check before committing)* |

### Formants

| Key | Current title | Proposed title |
|---|---|---|
| `formants_vocode` | Formants Formant Vocode (Pitch Bands) | Vocoder (Cross-Synth, Pitch Bands) |
| `formants_vocode_freq` | Formants Formant Vocode (Frequency Bands) | Vocoder (Cross-Synth, Hz Bands) |
| `formants_put_1` | Formants Put (Replace) | Replace Formants |
| `formants_put_2` | Formants Put (Layer) | Layer Formants |
| `oneform_put_1` | Oneform Put (Impose) | Impose Formant Snapshot |
| `oneform_put_2` | Oneform Put (Replace) | Replace With Formant Snapshot |
| `specfnu_specfnu_1` | Specfnu Narrow Formants | Narrow Formants |
| `specfnu_specfnu_2` | Specfnu Squeeze Formants | Squeeze Formants |
| `specfnu_specfnu_3` | Specfnu Invert Formants | Invert Formants |
| `specfnu_specfnu_4` | Specfnu Rotate Formants | Rotate Formants |
| `specfnu_specfnu_5` | Specfnu Spectral Negative | Spectral Negative |
| `specfnu_specfnu_8` | Specfnu Shift Formants | Shift Formants |
| `specfnu_specfnu_9` | Specfnu Move Formants | Move Formants |

### Combine (Spectral)

| Key | Current title | Proposed title |
|---|---|---|
| `combine_mean_1` | Combine Mean | Spectral Mean |
| `combine_mean_3` | Combine Mean Pitch | Spectral Mean (Pitch Only) |
| `combine_sum` | Combine Sum | Spectral Sum |
| `combine_diff` | Combine Difference | Spectral Difference |
| `combine_cross` | Combine Cross | Spectral Cross |
| `combine_max` | Combine Max | Spectral Maximum |
| `combine_interleave` | Combine Interleave | Spectral Interleave |
| `specsphinx_specsphinx_1` | Specsphinx Impose Channel Amplitudes | Impose Channel Amplitudes (2 Sounds) |
| `specsphinx_specsphinx_2` | Specsphinx Multiply Spectra | Spectral Cross-Multiply (2 Sounds) |
| `spectwin_spectwin_1` | Spectwin Spectral Blend (Formant vs Formant) | Spectral Blend (Formant ↔ Formant) |
| `spectwin_spectwin_2` | Spectwin Spectral Blend (Formant vs Total) | Spectral Blend (Formant ↔ Total) |
| `spectwin_spectwin_3` | Spectwin Spectral Blend (Total vs Formant) | Spectral Blend (Total ↔ Formant) |
| `spectwin_spectwin_4` | Spectwin Spectral Blend (Total vs Total) | Spectral Blend (Total ↔ Total) |

### Utility (no CDP-WASM-SUITE equivalent — kept as our own residual group)

| Key | Current title | Proposed title |
|---|---|---|
| `housekeep_extract_4` | Housekeep DC Offset | Remove DC Offset |
| `phase_phase_1` | Phase Invert Polarity | Invert Polarity |
| `phasor_phasor` | Phasor | Phase Interaction Streams |

---

## 7. Caveats

- This is a **proposal**, not applied to `catalog.toml`/`catalog_extra.toml` — no code or
  data changed as part of this pass.
- Entries marked `(?)` are best-effort naming from the existing `short_description` text,
  not independently re-verified against the real CDP binary's usage text the way the gap
  list was — a handful (`morph bridge`/`glide` especially) deserve a quick `./cdp/<bin>`
  check before being taken as settled.
- A few renamed titles collide across groups on purpose (e.g. two different "Bouncing
  Repeat"-ish entries, two "Freeze Spectrum"/"Hold Spectrum"-ish entries) because the
  underlying real CDP binaries are themselves near-duplicates — that's a fact about CDP,
  not a naming mistake to paper over.
- If this regroup is ever implemented, `ui/app.rs`'s subcategory picker (`CDP_GROUP_ALL`,
  the group list built around `app.rs:3856`/`3882`/`16765`) is the code that would need a
  new grouping key added to `ProcessDef` (or a mapping table layered on top of the existing
  `subcategory` string) — see the regression tests already guarding subcategory-picker
  behavior (`app.rs:16864`, `16883`) as the ones a regroup would need to keep passing or
  deliberately update.
