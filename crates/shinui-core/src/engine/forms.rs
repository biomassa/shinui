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

use crate::model::cdp::def::{IoKind, ParamKind, ParamValue, ProcessDef};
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
    let values = def.params.iter().map(|p| p.default_value()).collect();
    (def, values)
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
}
