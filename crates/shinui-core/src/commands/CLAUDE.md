# Notes for src/commands/

This file loads when Claude works under `src/commands/`. The root CLAUDE.md has the project-wide rules.

## Baseline correction: Remove DC Offset and High-Pass Filter

These are two Process commands, **not** one command with a mode. They answer different questions,
and their undo cost differs by six orders of magnitude.

**Remove DC Offset** (`commands/remove_dc.rs`) subtracts a constant: the level each channel is
centred on. That is correct for the fixed bias of a capture chain (ADC reference, coupling cap,
preamp), and useless against a baseline that moves. Its undo state is **one f32 per channel**: 224
bytes on a 56-channel take. `NormalizeCommand`/`GainCommand` copy the whole range. The cost is that
undo is accurate to a rounding error, not bit-exact: `(s - m) + m` is not always `s` in f32. The
error is ≤1 ULP, below a 24-bit LSB, and does not accumulate, because each redo measures again. This
small undo state is why it is a subtraction and not a filter preset.

**What "the level" means** is set by `dsp::DcEstimator`, default **median**. The mean is the DC
component by definition and makes the file's average exactly zero. But on real material the mean is
dominated by the asymmetry of the waveform. A user's file had *no* DC offset (short positive lobes,
long deep negative ones). The mean read -0.045, and "removing" it lifted the whole file, including
silence, off the zero line. On synthetic audio of that shape with zero offset: mean -0.163, median
0.000. Add a real +0.03 offset: the median reports +0.030, the mean -0.133. `dsp::median` is the
single definition. `App::dc_offset_estimate` uses it too, to pre-fill the *CDP* process of the same
name (`housekeep_extract_4`, "Remove DC Offset — housekeep"). So the shift that process opens with
and the correction this command applies agree. The two commands have the same name in different
places: the CDP one shifts the whole file by one value and needs CDP; this one is native and per
channel.

It is measured **per channel** and over the **whole file**. It is the second command that ignores
`operation_range` (the first is Remove Empty Channels).
- Per channel: two channels biased in opposite directions average toward zero, and one shared
  correction would fix neither. barber, the reference implementation, pools all channels into one
  figure and has this bug.
- Whole file: a bias belongs to the recording chain, not to a moment. A constant subtracted from
  part of a file makes a step edge (an audible click) at each boundary. And on a short selection of
  low-frequency content, the measured "offset" is mostly the waveform.

**High-Pass Filter** (`commands/high_pass.rs`, `dsp::high_pass_zero_phase`) is for a moving
baseline. It is an ordinary range operation and uses the selection, like Normalize/Gain/Fade. It is a
2nd-order Butterworth biquad (RBJ cookbook) run **forward, then backward**. The phase responses of
the two passes cancel exactly. The effective slope is 24 dB/oct, and the -3 dB point is slightly
above the named cutoff. It is zero-phase because a phase shift applied to each channel of a 30-mic
rig separately smears the imaging of the array, even with the "same" filter on every channel. The
cost is that it is non-causal, so it is an offline edit and playback cannot do it. Undo must store
the samples of the range: the inverse filter amplifies by the factor the forward filter attenuated,
so its rounding error at DC has no bound.

The filter state is **primed to the steady state for a constant input equal to the first sample**,
not started at zero. Zero state means the signal was silent before the range. Then a buffer that
starts on a DC bias (the case this filter is for) reads that bias as a step edge and gives a
decaying thump at the start of every channel. A cutoff at or above Nyquist has no passband:
`dsp::high_pass_zero_phase` leaves the audio unchanged, and `App::apply_high_pass` refuses it inline
with the file's actual rate. A degenerate filter would zero the take.

Both are menu-only, with no key: free Ctrl letters are almost gone and neither is used often. Both
are not on the streamed read-only allowlist, so a 30GB buffer refuses them: they are edits, and every
`Command` stores state from its document. The Remove DC Offset dialog has one choice row, like Fade
In/Out. `render_choice_dialog` is shared by all three, because a curve choice and an estimator choice
are the same dialog with a different word.

## Auto-Trim Silence (`model/silence.rs`, `commands/auto_trim.rs`)

Removes silence from a take: always leading and trailing, and internal gaps by default. It uses
`operation_range`, so with no selection it is the whole file.

**The threshold is measured, not a default.** The dialog opens with the measured value in an
editable field, the same way `App::dc_offset_estimate` pre-fills the CDP process. No constant fits:
-35 dBFS suits a loud mix and not a quiet field recording. `ThresholdMethod` has two methods,
because they disagree in the cases that matter:
- `NoiseFloor` (default): a low percentile of frame level plus a margin. It follows the quiet level
  of the recording.
- `PeakRelative`: a fixed distance below the peak. Predictable, but it ignores the floor: on a hissy
  take with a loud peak it lands above the hiss.

Both are clamped to at least `MIN_PEAK_TO_THRESHOLD_DB` below the peak. Material with no quiet part
then gives "nothing to trim", not a threshold that cuts into the signal.

**Detection uses frames.** A loud waveform crosses zero thousands of times a second, so a
per-sample threshold finds silence inside every note. `frame_levels` first reduces the audio to one
RMS value per `FRAME_MS` frame. **The loudest channel decides** a frame. Averaging across 56 channels
lets 48 dead inputs hide a live one (this is also why `snap_to_zero_crossing` takes the max across
channels). `min_silence` keeps a breath between words from being read as the end of the take.

`AutoTrimCommand` is one command for trim, excise, fade and marker remap. They are one decision and
must be one Ctrl+Z. **Every join is faded**, not only the outer two: closing an internal gap makes a
splice mid-take, and splices cause clicks. Gaps are inset by the same leading/trailing padding as the
ends, so each phrase keeps its breath. Markers and head/tail marks are remapped through the kept
segments and dropped when their audio was removed. This is the contract of Trim, extended to the
interior.

Undo reassembles by walking the **original timeline**, and puts segments and removed gaps back by
position. Emitting "segment, then the gap after it" is wrong when a gap is flush against the start of
the kept region: the audio comes back *reordered*. The command's tests use an ascending ramp, because
a constant buffer compares equal under every wrong order. The edges before fading are stored
separately, because reassembly cannot recover them.

It is not on the streamed read-only allowlist: it is an edit, and it stores what it removed.
