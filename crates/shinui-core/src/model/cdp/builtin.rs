//! The editor's built-in processes (M1′ D, decided 2026-12-09): tui-wave's Process menu —
//! Reverse, Trim, Technical Fades, Normalize, Gain, Fade In/Out, Resample, Mix to Mono, Mix
//! Multichannel to Stereo, Remove Empty Channels, Remove DC Offset, High-Pass Filter, Auto-trim
//! Silence — as catalog entries, so the process panel shows them like every other process.
//!
//! One mapping, [`run`], turns a key and its values into what the edit is: an undoable
//! [`Command`] on the document, or a new document (the two mixes). Apply runs it on the buffer;
//! a preview runs it on a throwaway document built from the input ([`render`]), so what plays is
//! what Apply does.

use crate::commands::{
    auto_trim::auto_trim_command,
    fade::{fade_command, technical_fades_command, FadeCurve},
    gain::gain_command,
    high_pass::high_pass_command,
    normalize::normalize_command,
    remove_channels::remove_channels_command,
    remove_dc::remove_dc_command,
    resample::resample_command,
    reverse::reverse_command,
    trim::trim_command,
};
use crate::model::command::Command;
use crate::model::document::{Document, Marker};
use crate::model::dsp::{self, DcEstimator};
use crate::model::silence::{self, ThresholdMethod};
use crate::model::stereo_mix::{self, StereoMixDest};

use super::def::{Category, ParamDef, ParamKind, ParamValue, ProcessDef};
use super::native::{native_def, number, toggle};

pub const REVERSE: &str = "builtin_reverse";
pub const TRIM: &str = "builtin_trim";
pub const TECH_FADES: &str = "builtin_technical_fades";
pub const NORMALIZE: &str = "builtin_normalize";
pub const GAIN: &str = "builtin_gain";
pub const FADE_IN: &str = "builtin_fade_in";
pub const FADE_OUT: &str = "builtin_fade_out";
pub const RESAMPLE: &str = "builtin_resample";
pub const MIX_MONO: &str = "builtin_mix_to_mono";
pub const MIX_STEREO: &str = "builtin_mix_to_stereo";
pub const REMOVE_EMPTY: &str = "builtin_remove_empty_channels";
pub const REMOVE_DC: &str = "builtin_remove_dc";
pub const HIGH_PASS: &str = "builtin_high_pass";
pub const AUTO_TRIM: &str = "builtin_auto_trim";

/// Technical Fades: fixed, as in tui-wave.
pub const TECHNICAL_FADE_MS: f64 = 5.0;
/// Mix to Stereo's limiter ceiling by default (decided 2026-12-09: −0.1 dB, as in the mockup;
/// tui-wave used the playback fold's −1 dB).
pub const MIX_STEREO_CEILING_DB: f64 = -0.1;
/// A mix row's gain at or below this is "mute" (−inf; JSON has no infinity).
pub const MUTE_DB: f64 = -200.0;

/// Whole-file processes: no preview, the selection is ignored (decided 2026-12-09).
pub fn is_whole_file(key: &str) -> bool {
    matches!(key, RESAMPLE | REMOVE_DC | REMOVE_EMPTY | TECH_FADES)
}
/// Applied at once from the menu, with nothing to set.
pub fn is_instant(key: &str) -> bool {
    matches!(key, REVERSE | TRIM | TECH_FADES)
}
/// Also a node in the node window (the range ones).
pub fn is_node(key: &str) -> bool {
    matches!(key, REVERSE | NORMALIZE | GAIN | FADE_IN | FADE_OUT | HIGH_PASS | MIX_MONO | MIX_STEREO)
}

fn choice(name: &str, description: &str, options: &[&str], default: usize) -> ParamDef {
    let mut p = toggle(name, description, false);
    p.kind = ParamKind::Choice { options: options.iter().map(|s| s.to_string()).collect(), default };
    p
}
fn list(name: &str, description: &str, default: Vec<f64>) -> ParamDef {
    let mut p = number(name, description, MUTE_DB, 24.0, 0.1, 0.0, false);
    p.kind = ParamKind::NumberList { separator: " ".into(), min: MUTE_DB, max: 24.0, step: 0.1, default, integer: false };
    p
}

fn def(key: &str, title: &str, short: &str, params: Vec<ParamDef>) -> ProcessDef {
    let mut d = native_def(key, "builtin", title, short, short, params);
    d.category = Category::Builtin;
    d.subcategory = String::new();
    // The mixes change the channel count: always a new file.
    d.output_new_buffer = matches!(key, MIX_MONO | MIX_STEREO);
    d
}

/// The built-in catalog, in the Process menu's order.
pub fn process_defs() -> Vec<ProcessDef> {
    let curve = |dir: &str| choice("Curve", &format!("Shape of the fade {dir}."), &["Exp", "Log", "Linear"], 0);
    vec![
        def(REVERSE, "Reverse", "Plays the samples backward.", vec![]),
        def(TRIM, "Trim", "Throws away everything outside the selection.", vec![]),
        def(TECH_FADES, "Technical Fades", "Adds 5 ms fades at both ends of the file.", vec![]),
        def(NORMALIZE, "Normalize", "Raises the level to a target peak.", vec![number("Target", "Peak level to reach, in dBFS.", -60.0, 0.0, 0.1, 0.0, false)]),
        def(
            GAIN,
            "Gain",
            "Changes the level by a number of decibels.",
            vec![
                choice("Mode", "One gain for every channel, or one per channel (stereo).", &["Both", "Per channel"], 0),
                number("Gain", "Gain in dB (Left in per-channel mode).", -60.0, 24.0, 0.1, 0.0, false),
                number("Right", "Right channel gain in dB.", -60.0, 24.0, 0.1, 0.0, false),
                toggle("Soft clip (tanh)", "Runs the result through a tanh limiter instead of letting it clip.", false),
            ],
        ),
        def(FADE_IN, "Fade In", "Raises the level from silence.", vec![curve("in")]),
        def(FADE_OUT, "Fade Out", "Lowers the level to silence.", vec![curve("out")]),
        def(RESAMPLE, "Resample", "Changes the sample rate.", vec![number("Rate", "New sample rate in Hz.", 8000.0, 384_000.0, 1.0, 48_000.0, false)]),
        def(
            MIX_MONO,
            "Mix to Mono",
            "Sums the channels into one, in a new file.",
            vec![list("Gains", "Gain per channel in dB; mute silences a channel.", vec![0.0, 0.0]), toggle("Soft clip (tanh)", "Runs the mix through a tanh limiter.", false)],
        ),
        def(
            MIX_STEREO,
            "Mix Multichannel to Stereo",
            "Routes every channel to Left, Right, Both or Skip, into a new stereo file.",
            vec![
                list("Destinations", "Per channel: 0 Left, 1 Right, 2 Both, 3 Skip.", vec![0.0, 1.0]),
                list("Gains", "Attenuation per channel in dB.", vec![f64::from(stereo_mix::DEFAULT_ATTENUATION_DB); 2]),
                toggle("Limiter", "Soft-limits the summed legs.", true),
                number("Ceiling", "The limiter's ceiling in dBFS.", -24.0, 6.0, 0.1, MIX_STEREO_CEILING_DB, false),
            ],
        ),
        def(REMOVE_EMPTY, "Remove Empty Channels", "Drops the channels that hold nothing.", vec![number("Threshold", "Channels peaking below this (dBFS) are removed.", -120.0, 0.0, 0.1, -48.0, false)]),
        def(REMOVE_DC, "Remove DC Offset", "Recentres each channel on zero.", vec![choice("Measure by", "Median: the level the signal sits on. Mean: the strict DC component.", &["Median", "Mean"], 0)]),
        def(HIGH_PASS, "High-Pass Filter", "Removes a drifting baseline below a cutoff.", vec![number("Cutoff", "Cutoff frequency in Hz.", 1.0, 20_000.0, 1.0, f64::from(dsp::HIGH_PASS_DEFAULT_HZ), false)]),
        def(
            AUTO_TRIM,
            "Auto-trim Silence",
            "Trims silence at the ends and, optionally, inside.",
            vec![
                choice("Threshold by", "Noise floor: a margin above the recording's quiet level. Peak: a fixed distance below the peak.", &["Noise floor", "Peak"], 0),
                number("Threshold", "Level (dBFS) below which a stretch counts as silence; measured from the audio.", -120.0, 0.0, 0.1, -60.0, false),
                number("Min. silence", "How long (s) a quiet stretch must last to count.", 0.0, 10.0, 0.01, 0.10, false),
                number("Keep before", "Kept before each sounding part (ms).", 0.0, 2000.0, 1.0, 30.0, false),
                number("Keep after", "Kept after each sounding part (ms).", 0.0, 2000.0, 1.0, 100.0, false),
                number("Fade", "Fade at every cut (ms).", 0.0, 500.0, 1.0, 5.0, false),
                toggle("Remove gaps inside", "Also removes silent stretches inside the take.", true),
                toggle("Snap to zero crossings", "Moves the cut points to zero crossings.", true),
            ],
        ),
    ]
}

fn num(values: &[ParamValue], i: usize, fallback: f64) -> f64 {
    match values.get(i) {
        Some(ParamValue::Number(v)) if v.is_finite() => *v,
        _ => fallback,
    }
}
fn flag(values: &[ParamValue], i: usize, fallback: bool) -> bool {
    match values.get(i) {
        Some(ParamValue::Toggle(v)) => *v,
        _ => fallback,
    }
}
fn pick(values: &[ParamValue], i: usize) -> usize {
    match values.get(i) {
        Some(ParamValue::Choice(c)) => *c,
        _ => 0,
    }
}
fn nums(values: &[ParamValue], i: usize) -> Vec<f64> {
    match values.get(i) {
        Some(ParamValue::List(v)) => v.clone(),
        _ => Vec::new(),
    }
}
fn curve(c: usize) -> FadeCurve {
    match c {
        1 => FadeCurve::Log,
        2 => FadeCurve::Linear,
        _ => FadeCurve::Exp,
    }
}

/// What a built-in does to a document.
pub enum Outcome {
    /// An undoable edit of the document itself.
    Edit(Box<dyn Command>),
    /// A new document (the mixes); the source stays as it is.
    NewDoc(Document),
}

/// Mix to Stereo's routing per channel: the stored codes, else tui-wave's default (odd channels
/// left, even right, by original number).
pub fn stereo_dests(values: &[ParamValue], doc: &Document) -> Vec<StereoMixDest> {
    let codes = nums(values, 0);
    let originals: Vec<usize> = (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect();
    let defaults = stereo_mix::default_dests_for(&originals);
    (0..doc.channel_count())
        .map(|c| match codes.get(c).map(|x| x.round() as i64) {
            Some(0) => StereoMixDest::Left,
            Some(1) => StereoMixDest::Right,
            Some(2) => StereoMixDest::Both,
            Some(3) => StereoMixDest::Skip,
            _ => defaults[c],
        })
        .collect()
}
fn db_or_mute(x: Option<&f64>, fallback: f32) -> Option<f32> {
    match x {
        Some(v) if *v <= MUTE_DB => None,
        Some(v) => Some(*v as f32),
        None => Some(fallback),
    }
}

/// What Auto-trim would do, or `None` when there is nothing to trim (tui-wave's
/// `auto_trim_outcome`): the kept region, the inner ranges to remove, and the frames removed.
pub struct TrimPlan {
    pub keep: (usize, usize),
    pub removed: Vec<(usize, usize)>,
    pub silence_frames: usize,
    pub gaps: usize,
}
pub fn auto_trim_plan(values: &[ParamValue], doc: &Document, range: (usize, usize)) -> Option<TrimPlan> {
    let rate = doc.sample_rate.max(1);
    let levels = silence::frame_levels(&doc.channels, range, rate);
    let method = if pick(values, 0) == 1 { ThresholdMethod::PeakRelative } else { ThresholdMethod::NoiseFloor };
    let threshold = num(values, 1, f64::from(silence::auto_threshold_db(&levels, method).unwrap_or(-60.0))) as f32;
    let plan = silence::plan(&levels, range, rate, threshold, num(values, 2, 0.1))?;
    let ms = |v: f64| (v.max(0.0) / 1000.0 * f64::from(rate)) as usize;
    let (pad_before, pad_after) = (ms(num(values, 3, 30.0)), ms(num(values, 4, 100.0)));
    let mut start = plan.start.saturating_sub(pad_before).max(range.0);
    let mut end = (plan.end + pad_after).min(range.1);
    if flag(values, 7, true) {
        let (a, b) = doc.snap_range_to_zero_crossing(start, end);
        start = a.max(range.0);
        end = b.min(range.1);
    }
    let removed: Vec<(usize, usize)> = if flag(values, 6, true) {
        plan.gaps
            .iter()
            .filter_map(|&(gs, ge)| {
                let from = gs.saturating_add(pad_after).max(start);
                let to = ge.saturating_sub(pad_before).min(end);
                (from < to).then_some((from, to))
            })
            .collect()
    } else {
        Vec::new()
    };
    if start >= end || (start == range.0 && end == range.1 && removed.is_empty()) {
        return None;
    }
    let inner: usize = removed.iter().map(|(s, e)| e - s).sum();
    Some(TrimPlan { keep: (start, end), gaps: removed.len(), removed, silence_frames: (start - range.0) + (range.1 - end) + inner })
}
/// The threshold Auto-trim measures for `method` (0 noise floor, 1 peak) over `range`.
pub fn measured_threshold(doc: &Document, range: (usize, usize), method: usize) -> Option<f32> {
    let levels = silence::frame_levels(&doc.channels, range, doc.sample_rate.max(1));
    silence::auto_threshold_db(&levels, if method == 1 { ThresholdMethod::PeakRelative } else { ThresholdMethod::NoiseFloor })
}

/// The edit a built-in makes on `doc` over `range` (the selection, or the whole file). A
/// whole-file process ignores `range`. `Err` is a message for the user.
pub fn run(key: &str, values: &[ParamValue], doc: &Document, range: (usize, usize)) -> Result<Outcome, String> {
    let (s, e) = range;
    let len = doc.len_samples();
    let edit = |c: Box<dyn Command>| Ok(Outcome::Edit(c));
    match key {
        REVERSE => edit(reverse_command(s, e)),
        TRIM => edit(trim_command(s, e)),
        TECH_FADES => edit(technical_fades_command(((f64::from(doc.sample_rate) * TECHNICAL_FADE_MS / 1000.0).round() as usize).max(1))),
        NORMALIZE => edit(normalize_command(s, e, num(values, 0, 0.0) as f32)),
        GAIN => {
            let g = num(values, 1, 0.0) as f32;
            let gains = if pick(values, 0) == 1 && doc.channel_count() == 2 { vec![g, num(values, 2, 0.0) as f32] } else { vec![g; doc.channel_count().max(1)] };
            edit(gain_command(s, e, gains, flag(values, 3, false)))
        }
        FADE_IN => edit(fade_command(s, e, true, curve(pick(values, 0)))),
        FADE_OUT => edit(fade_command(s, e, false, curve(pick(values, 0)))),
        RESAMPLE => {
            let rate = num(values, 0, 48_000.0).round();
            if !(8000.0..=384_000.0).contains(&rate) {
                return Err("The rate must be between 8000 and 384000 Hz.".into());
            }
            if rate as u32 == doc.sample_rate {
                return Err(format!("The file is already at {} Hz.", doc.sample_rate));
            }
            edit(resample_command(rate as u32))
        }
        REMOVE_EMPTY => {
            let gone = dsp::channels_below(&doc.channels, num(values, 0, -48.0) as f32);
            if gone.is_empty() {
                return Err("No channel is below the threshold.".into());
            }
            if gone.len() == doc.channel_count() {
                return Err("Every channel is below the threshold; nothing would be left.".into());
            }
            edit(remove_channels_command(gone))
        }
        REMOVE_DC => edit(remove_dc_command(if pick(values, 0) == 1 { DcEstimator::Mean } else { DcEstimator::Median })),
        HIGH_PASS => {
            let hz = num(values, 0, f64::from(dsp::HIGH_PASS_DEFAULT_HZ)) as f32;
            let nyquist = doc.sample_rate as f32 / 2.0;
            if !(hz > 0.0 && hz < nyquist) {
                return Err(format!("The cutoff must be between 0 and {nyquist:.0} Hz (half this file's {} Hz rate).", doc.sample_rate));
            }
            edit(high_pass_command(s, e, hz))
        }
        AUTO_TRIM => {
            let plan = auto_trim_plan(values, doc, range).ok_or("There's no silence to trim at this threshold.")?;
            let fade = (num(values, 5, 5.0).max(0.0) / 1000.0 * f64::from(doc.sample_rate)) as usize;
            edit(auto_trim_command(plan.keep, plan.removed, fade))
        }
        MIX_MONO | MIX_STEREO => {
            let e = e.min(len);
            let markers: Vec<Marker> = doc.markers.iter().filter(|m| m.position >= s && m.position < e).map(|m| Marker { position: m.position - s, label: m.label.clone() }).collect();
            let channels = if key == MIX_MONO {
                let gains = nums(values, 0);
                let mut mixed = vec![0.0f32; e - s];
                for (c, ch) in doc.channels.iter().enumerate() {
                    let Some(db) = db_or_mute(gains.get(c), 0.0) else { continue };
                    let g = dsp::db_to_linear(db);
                    for (o, &v) in mixed.iter_mut().zip(&ch[s..e]) {
                        *o += v * g;
                    }
                }
                if flag(values, 1, false) {
                    mixed.iter_mut().for_each(|x| *x = x.tanh());
                }
                vec![mixed]
            } else {
                let dests = stereo_dests(values, doc);
                let gains_raw = nums(values, 1);
                let gains: Vec<Option<f32>> = (0..doc.channel_count()).map(|c| db_or_mute(gains_raw.get(c), stereo_mix::DEFAULT_ATTENUATION_DB)).collect();
                let ceiling = flag(values, 2, true).then(|| dsp::db_to_linear(num(values, 3, MIX_STEREO_CEILING_DB) as f32));
                stereo_mix::mix_to_stereo(&doc.channels, s, e - s, &dests, &gains, ceiling)
            };
            Ok(Outcome::NewDoc(Document { channels: channels.into(), sample_rate: doc.sample_rate, bits_per_sample: doc.bits_per_sample, dirty: true, markers, ..Document::default() }))
        }
        _ => Err(format!("{key} isn't a built-in process")),
    }
}

/// A built-in's result on `channels` at `rate` (a preview or a node): the same edit Apply makes,
/// over all of the input. Returns the channels and their rate.
pub fn render(key: &str, values: &[ParamValue], channels: Vec<Vec<f32>>, rate: u32) -> Result<(Vec<Vec<f32>>, u32), String> {
    let mut doc = Document { channels: channels.into(), sample_rate: rate, ..Document::default() };
    let range = (0, doc.len_samples());
    // Nothing to trim is an answer, not a failure: the preview is the input as it is.
    if key == AUTO_TRIM && auto_trim_plan(values, &doc, range).is_none() {
        return Ok((doc.channels.to_vec(), doc.sample_rate));
    }
    match run(key, values, &doc, range)? {
        Outcome::Edit(mut c) => {
            c.execute(&mut doc);
            Ok((doc.channels.to_vec(), doc.sample_rate))
        }
        Outcome::NewDoc(d) => Ok((d.channels.to_vec(), d.sample_rate)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> Document {
        let a: Vec<f32> = (0..1000).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        let b: Vec<f32> = a.iter().map(|v| v * 0.25).collect();
        Document { channels: vec![a, b].into(), sample_rate: 44_100, ..Document::default() }
    }
    fn defaults(key: &str) -> Vec<ParamValue> {
        let d = process_defs().into_iter().find(|d| d.key == key).unwrap();
        d.params.iter().map(|p| p.default_value()).collect()
    }

    /// Preview and Apply go through the same edit, so they give the same samples.
    #[test]
    fn render_matches_apply_for_every_range_process() {
        for key in [REVERSE, NORMALIZE, GAIN, FADE_IN, FADE_OUT, HIGH_PASS] {
            let mut d = doc();
            let vals = defaults(key);
            let Outcome::Edit(mut c) = run(key, &vals, &d, (0, 1000)).unwrap() else { panic!("{key}") };
            c.execute(&mut d);
            let (rendered, _) = render(key, &vals, doc().channels.to_vec(), 44_100).unwrap();
            assert_eq!(rendered, d.channels.to_vec(), "{key}");
        }
    }

    #[test]
    fn mixes_make_new_documents_with_the_right_width() {
        let d = doc();
        let Outcome::NewDoc(m) = run(MIX_MONO, &defaults(MIX_MONO), &d, (100, 300)).unwrap() else { panic!() };
        assert_eq!((m.channel_count(), m.len_samples()), (1, 200));
        let Outcome::NewDoc(st) = run(MIX_STEREO, &defaults(MIX_STEREO), &d, (0, 1000)).unwrap() else { panic!() };
        assert_eq!(st.channel_count(), 2);
    }

    #[test]
    fn every_builtin_has_a_def_and_runs_or_refuses_with_a_reason() {
        let d = doc();
        for def in process_defs() {
            assert_eq!(def.backend(), super::super::def::Backend::Builtin);
            let r = run(&def.key, &defaults(&def.key), &d, (0, 1000));
            if let Err(msg) = &r {
                assert!(!msg.is_empty(), "{}", def.key);
            }
        }
    }
}
