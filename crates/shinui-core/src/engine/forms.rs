//! A process's parameter form as the editor shows it for the current selection.
//!
//! Copied as behaviour from tui-wave's `cdp_fields_for`: some catalog values only make sense
//! against the audio about to be processed, so the form adjusts them first:
//! - `range_scales_with_input_duration`: the catalog's min/max/default are multipliers of the
//!   selection's duration, nudged a hundredth of a second inward (CDP re-derives the bound from
//!   its own reading of the file and can round the other way);
//! - `default_from_dc_offset`: the default is the shift that removes the measured DC offset
//!   (the median of the selection, per channel when a channel split says so);
//! - a generator's sample-rate choice starts at the buffer's rate, so its result splices in.

use crate::model::cdp::def::{CrystalVdat, HiliteBandRow, IoKind, ParamDef, ParamKind, ParamValue, ProcessDef};
use crate::model::document::Document;

/// The definition with ranges and defaults adjusted for `doc`'s `range` (frames), and the
/// default value of every parameter.
pub fn form_for(def: &ProcessDef, doc: Option<&Document>, range: Option<(usize, usize)>) -> (ProcessDef, Vec<ParamValue>) {
    let mut def = def.clone();
    if let (Some(doc), Some((start, end))) = (doc, range) {
        let duration = end.saturating_sub(start) as f64 / f64::from(doc.sample_rate.max(1));
        let channel_split = def.channel_split.clone();
        for (i, param) in def.params.iter_mut().enumerate() {
            let scales = param.range_scales_with_input_duration;
            let dc = param.default_from_dc_offset;
            let ParamKind::Number { min, max, step, default, .. } = &mut param.kind else { continue };
            if scales && duration > 0.0 {
                let (lo, hi) = (*min * duration + 0.01, (*max * duration - 0.01).max(*min * duration + 0.01));
                *default = (*default * duration).clamp(lo, hi);
                *min = lo;
                *max = hi;
            }
            if dc {
                // Which samples: one channel's for a channel-split parameter, else all of them.
                let channel = channel_split.as_ref().and_then(|s| {
                    if s.param == i { None } else { s.extra.iter().position(|&p| p == i).map(|k| k + 1) }
                });
                let offset = dc_offset_estimate(doc, start, end, channel);
                *default = dc_offset_shift(offset, *step).clamp(*min, *max);
            }
        }
    }
    if def.input == IoKind::None {
        if let Some(rate) = doc.map(|d| d.sample_rate.to_string()) {
            for param in &mut def.params {
                if let ParamKind::Choice { options, default } = &mut param.kind {
                    if let Some(pos) = options.iter().position(|o| *o == rate) {
                        *default = pos;
                    }
                }
            }
        }
    }
    let duration = match (doc, range) {
        (Some(doc), Some((start, end))) if end > start => (end - start) as f64 / f64::from(doc.sample_rate.max(1)),
        _ => 1.0,
    };
    let mut values: Vec<ParamValue> = def.params.iter().map(|p| seeded(p, duration)).collect();
    fill_default_preset(&def, &mut values);
    (def, values)
}

/// The rows the default internal preset sets show that preset's values: the script applies it
/// over them at run time, so the plain defaults would show what does not run (Rhythmic
/// Imprinting's Pulse Lock and 19 others, decided 2026-12-13).
fn fill_default_preset(def: &ProcessDef, values: &mut [ParamValue]) {
    let Some(pp) = def.preset_param else { return };
    let Some(ParamValue::Choice(option)) = values.get(pp) else { return };
    let Some(preset) = def.script_presets.iter().find(|p| p.option == *option) else { return };
    for (i, v) in preset.pairs() {
        let (Some(param), Some(slot)) = (def.params.get(i), values.get_mut(i)) else { continue };
        match (&param.kind, &*slot) {
            (ParamKind::Choice { options, .. }, ParamValue::Choice(_)) => {
                if let Some(c) = crate::model::cdp::def::script_preset_choice(v, options.len()) {
                    *slot = ParamValue::Choice(c);
                }
            }
            (ParamKind::Toggle { .. }, ParamValue::Toggle(_)) => *slot = ParamValue::Toggle(v != 0.0),
            (ParamKind::Number { .. }, ParamValue::Number(_)) => *slot = ParamValue::Number(v),
            _ => {}
        }
    }
}

/// A parameter's starting value. Data the catalog has no default for starts with something
/// that runs, so the preview works at once (decided 2026-12-07): a curve-only parameter a flat
/// curve at its default (with a one-step bump in the middle), a time list four times evenly spaced across the selection, a value
/// list one entry at the default, a table one row of column defaults, a band list one band
/// that raises its level, crystal data four points and a short event envelope.
fn seeded(p: &ParamDef, duration: f64) -> ParamValue {
    let value = p.default_value();
    // A curve drawn for a Demo-window script: flat at its default, or off (no points) when
    // optional — the script treats an empty curve as not drawn (decided 2026-12-07).
    if let (Some(curve), ParamKind::Number { default, .. }) = (&p.praat_drawn_curve, &p.kind) {
        return ParamValue::Breakpoints(if !curve.seed.is_empty() {
            let scale = if curve.seed_relative { duration } else { 1.0 };
            curve.seed.iter().map(|&(t, v)| (t * scale, v)).collect()
        } else if curve.optional {
            Vec::new()
        } else {
            vec![(0.0, *default), (duration, *default)]
        });
    }
    match (&p.kind, value) {
        (ParamKind::Number { default, min, max, step, integer, .. }, ParamValue::Number(_)) if p.required_envelope => {
            // Flat, with a one-step bump in the middle: `fractal wave`/`spectrum` hang on any
            // straight two-point line (tui-wave's starting shape, for the same reason).
            let v = if *integer { default.round() } else { *default };
            // A curve with its own time (a pattern, an event, an impulse) starts 1 s long.
            let duration = if p.curve_axis == crate::model::cdp::def::CurveAxis::Own { 1.0 } else { duration };
            let bump = (if v + step <= *max { v + step } else { v - step }).clamp(*min, *max);
            ParamValue::Breakpoints(vec![(0.0, v), (duration / 2.0, bump), (duration, v)])
        }
        (ParamKind::Number { default, min, max, integer, .. }, ParamValue::Number(_)) if p.required_list => {
            if p.list_is_time_sequence {
                let hi = max.min(duration);
                ParamValue::List((1..=4).map(|k| (duration * f64::from(k) / 5.0).clamp(*min, hi)).collect())
            } else {
                ParamValue::List(vec![if *integer { default.round() } else { *default }])
            }
        }
        (ParamKind::Table { default_rows, .. }, ParamValue::Table(rows)) if rows.is_empty() && !default_rows.is_empty() => {
            ParamValue::Table(default_rows.clone())
        }
        (ParamKind::Table { columns, .. }, ParamValue::Table(rows)) if rows.is_empty() => {
            ParamValue::Table(vec![columns.iter().map(|c| if c.integer { c.default.round() } else { c.default }).collect()])
        }
        (ParamKind::MarkerTimeList { markers, default, .. }, ParamValue::MarkerTimeList(list)) if list.is_empty() => {
            ParamValue::MarkerTimeList(vec![(*markers.first().unwrap_or(&'a'), default.min(duration))])
        }
        (ParamKind::HiliteBand { lofrq, hifrq, amp1, amp2, transpose }, ParamValue::HiliteBand(rows)) if rows.is_empty() => {
            ParamValue::HiliteBand(vec![HiliteBandRow {
                lofrq: lofrq.default,
                hifrq: hifrq.default,
                amp_bit: true,
                ramp_bit: false,
                transpose_bit: false,
                add_bit: false,
                amp1: amp1.default,
                amp2: amp2.default,
                transpose_value: transpose.default,
                transpose_additive: false,
            }])
        }
        (ParamKind::CrystalVdat, ParamValue::CrystalVdat(c)) if c.vertices.is_empty() => ParamValue::CrystalVdat(CrystalVdat {
            vertices: vec![[0.5, 0.0, 0.0], [-0.5, 0.0, 0.0], [0.0, 0.5, 0.0], [0.0, -0.5, 0.5]],
            envelope: vec![(0.0, 0.0), (0.02, 1.0), (0.25, 0.0)],
        }),
        (_, value) => value,
    }
}

/// The median sample of the range (one channel, or all), as tui-wave measures DC offset.
fn dc_offset_estimate(doc: &Document, start: usize, end: usize, channel: Option<usize>) -> f64 {
    let mut values: Vec<f32> = Vec::new();
    for (i, samples) in doc.channels.iter().enumerate() {
        if channel.is_some_and(|c| c != i) {
            continue;
        }
        let end = end.min(samples.len());
        values.extend_from_slice(&samples[start.min(end)..end]);
    }
    crate::model::dsp::median(&mut values) as f64
}

/// The shift that removes `offset`; at least one step, so the default is never a no-op 0.
fn dc_offset_shift(offset: f64, step: f64) -> f64 {
    let shift = -offset;
    if !shift.is_finite() || shift.abs() < step { step } else { shift }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::cdp::CdpCatalog;

    #[test]
    fn a_duration_scaled_range_becomes_seconds_of_the_selection() {
        let cat = CdpCatalog::load(None).0;
        let Some(def) = cat.processes.iter().find(|p| p.params.iter().any(|q| q.range_scales_with_input_duration)) else { return };
        let i = def.params.iter().position(|q| q.range_scales_with_input_duration).unwrap();
        let doc = Document { channels: vec![vec![0.0f32; 96_000]].into(), sample_rate: 48_000, ..Document::default() };
        let (form, values) = form_for(def, Some(&doc), Some((0, 96_000)));
        let ParamKind::Number { min, max, .. } = form.params[i].kind else { panic!() };
        let ParamKind::Number { min: m0, max: x0, .. } = def.params[i].kind else { panic!() };
        assert!((min - (m0 * 2.0 + 0.01)).abs() < 1e-9 && (max - (x0 * 2.0 - 0.01).max(min)).abs() < 1e-9);
        assert!(matches!(values[i], ParamValue::Number(v) if v >= min && v <= max));
    }

    /// Rhythmic Imprinting's default Preset is Pulse Lock: its rows open with Pulse Lock's values
    /// (the script applies them at run time), and a preset-free process keeps its own defaults.
    #[test]
    fn the_default_internal_preset_fills_its_rows() {
        let cat = CdpCatalog::load(None).0;
        let def = cat.find("praat_py_rhythmic_imprinting").expect("in catalog");
        let idx = |n: &str| def.params.iter().position(|p| p.name == n).unwrap();
        let (_, values) = form_for(def, None, None);
        assert_eq!(values[idx("Segmentation_sensitivity")], ParamValue::Number(0.7));
        assert_eq!(values[idx("Crossfade_ms")], ParamValue::Number(6.0));
        assert_eq!(values[idx("Matching_method")], ParamValue::Choice(0), "Acoustic");
        assert_eq!(values[idx("Avoid_repetition")], ParamValue::Toggle(true));
        assert_eq!(values[idx("Random_seed")], def.params[idx("Random_seed")].default_value(), "not in the preset");
        // Every catalog process: a row the default preset names holds the preset's value.
        for def in &cat.processes {
            let (_, values) = form_for(def, None, None);
            let Some(pp) = def.preset_param else { continue };
            let ParamValue::Choice(c) = values[pp] else { continue };
            let Some(sp) = def.script_presets.iter().find(|p| p.option == c) else { continue };
            for (i, v) in sp.pairs() {
                match &values[i] {
                    ParamValue::Number(x) => assert_eq!(*x, v, "{} row {i}", def.key),
                    ParamValue::Toggle(t) => assert_eq!(*t, v != 0.0, "{} row {i}", def.key),
                    _ => {}
                }
            }
        }
    }

    #[test]
    fn data_without_a_catalog_default_starts_with_something_that_runs() {
        let cat = CdpCatalog::load(None).0;
        let doc = Document { channels: vec![vec![0.0f32; 96_000]].into(), sample_rate: 48_000, ..Document::default() };
        let mut seen = 0;
        for def in &cat.processes {
            let (_, values) = form_for(def, Some(&doc), Some((0, 96_000)));
            for (p, v) in def.params.iter().zip(&values) {
                match v {
                    ParamValue::Breakpoints(b) if p.required_envelope => {
                        assert_eq!(b.len(), 3);
                        let own = p.curve_axis == crate::model::cdp::def::CurveAxis::Own;
                        assert_eq!(b[2].0, if own { 1.0 } else { 2.0 });
                        seen += 1;
                    }
                    ParamValue::List(l) if p.required_list => {
                        assert!(!l.is_empty());
                        if p.list_is_time_sequence {
                            assert!(l.windows(2).all(|w| w[1] > w[0]) && *l.last().unwrap() < 2.0, "{}: {l:?}", def.title);
                        }
                        seen += 1;
                    }
                    ParamValue::Table(t) => assert!(!t.is_empty(), "{}", def.title),
                    ParamValue::MarkerTimeList(m) => assert!(!m.is_empty()),
                    ParamValue::HiliteBand(h) => assert!(!h.is_empty()),
                    ParamValue::CrystalVdat(c) => assert!(c.validate().is_ok(), "{:?}", c.validate()),
                    ParamValue::Number(_) => assert!(!p.required_envelope && !p.required_list, "{} :: {}", def.title, p.name),
                    _ => {}
                }
            }
        }
        assert!(seen >= 60, "{seen}");
    }

    #[test]
    fn curve_axis_is_only_set_on_curve_only_params() {
        use crate::model::cdp::def::CurveAxis;
        let cat = CdpCatalog::load(None).0;
        let (mut own, mut pitch) = (0, 0);
        for def in &cat.processes {
            for p in &def.params {
                match p.curve_axis {
                    CurveAxis::Selection => {}
                    CurveAxis::Own => own += 1,
                    CurveAxis::PitchTrack => pitch += 1,
                }
                if p.curve_axis != CurveAxis::Selection {
                    assert!(p.required_envelope, "{} :: {}", def.key, p.name);
                }
            }
        }
        assert_eq!((own, pitch), (16, 27));
    }
}
