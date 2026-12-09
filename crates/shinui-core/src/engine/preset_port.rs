//! Presets shared by the editor's process panel and the node window (decided 2026-12-09).
//!
//! One stored form: the editor's (times in seconds of the selection, automation as
//! `Breakpoints`) plus the length they were saved over (`CdpPreset::duration`). A node's values
//! hold times as fractions of its input (`RelativeTimes`) and curves as `EnvelopeRef`s into its
//! patch's bank, which mean nothing outside that patch; this module converts both ways.

use crate::model::cdp::def::{CurveAxis, ParamDef, ParamKind, ParamValue, ProcessDef};
use crate::model::cdp::envelope_bank::EnvelopeBank;

/// Whether a node keeps `value` of `p` as fractions of its input, and with which time column
/// (tables). The rule `node_form` wraps a new node's values by.
pub fn relative_column(p: &ParamDef, value: &ParamValue) -> Option<Option<usize>> {
    match (&p.kind, value) {
        (ParamKind::Number { .. }, ParamValue::List(_)) if p.required_list && p.list_is_time_sequence => Some(None),
        (ParamKind::MarkerTimeList { .. }, ParamValue::MarkerTimeList(_)) => Some(None),
        (ParamKind::Table { time_column: Some(c), .. }, ParamValue::Table(_)) => Some(Some(*c)),
        // A Praat drawn curve over the input (UPIC's arcs keep their own Duration_s).
        (_, ParamValue::Breakpoints(_)) if p.praat_drawn_curve.as_ref().is_some_and(|c| c.arc.is_none()) => Some(None),
        (ParamKind::Number { .. }, ParamValue::Number(_)) if p.range_scales_with_input_duration => Some(None),
        _ => None,
    }
}

/// An automation curve over the selection (not one with its own time axis, not a drawing).
fn is_selection_curve(p: &ParamDef, value: &ParamValue) -> bool {
    matches!(value, ParamValue::Breakpoints(_)) && p.curve_axis != CurveAxis::Own && p.praat_drawn_curve.is_none()
}

/// `value`'s times scaled by `k` (the time column only, for a table).
fn scale_times(value: &ParamValue, column: Option<usize>, k: f64) -> ParamValue {
    match value {
        ParamValue::List(ts) => ParamValue::List(ts.iter().map(|t| t * k).collect()),
        ParamValue::MarkerTimeList(ms) => ParamValue::MarkerTimeList(ms.iter().map(|&(m, t)| (m, t * k)).collect()),
        ParamValue::Table(rows) => ParamValue::Table(
            rows.iter().map(|row| row.iter().enumerate().map(|(c, &x)| if Some(c) == column { x * k } else { x }).collect()).collect(),
        ),
        ParamValue::Breakpoints(ps) => ParamValue::Breakpoints(ps.iter().map(|&(t, v)| (t * k, v)).collect()),
        ParamValue::Number(x) => ParamValue::Number(x * k),
        other => other.clone(),
    }
}

/// The latest time in a value, for fitting a preset that recorded no length.
fn last_time(value: &ParamValue, column: Option<usize>) -> f64 {
    match value {
        ParamValue::List(ts) => ts.iter().copied().fold(0.0, f64::max),
        ParamValue::MarkerTimeList(ms) => ms.iter().map(|m| m.1).fold(0.0, f64::max),
        ParamValue::Table(rows) => column.map_or(0.0, |c| rows.iter().filter_map(|r| r.get(c).copied()).fold(0.0, f64::max)),
        ParamValue::Breakpoints(ps) => ps.iter().map(|p| p.0).fold(0.0, f64::max),
        _ => 0.0,
    }
}

/// A stored preset's values as a node holds them. Times become fractions of `duration` (the
/// length the preset was saved over), else of `input` (the node's input, for presets that
/// recorded none), else of the preset's latest time, so it ends at the end of the input.
/// Automation curves over the selection come back as `Breakpoints` over 0–1 in time; the window
/// turns them into curves of the node's own.
pub fn preset_to_node(def: &ProcessDef, values: &[ParamValue], duration: Option<f64>, input: Option<f64>) -> Vec<ParamValue> {
    let fitted = || {
        def.params
            .iter()
            .zip(values)
            .map(|(p, v)| match relative_column(p, v) {
                Some(c) if !matches!(v, ParamValue::Number(_)) => last_time(v, c),
                None if is_selection_curve(p, v) => last_time(v, None),
                _ => 0.0,
            })
            .fold(0.0, f64::max)
    };
    let d = duration.filter(|d| *d > 0.0).or(input.filter(|d| *d > 0.0)).unwrap_or_else(fitted);
    let k = if d > 0.0 { 1.0 / d } else { 1.0 };
    def.params
        .iter()
        .zip(values)
        .map(|(p, v)| match relative_column(p, v) {
            Some(column) => ParamValue::RelativeTimes { value: Box::new(scale_times(v, column, k)), column },
            None if is_selection_curve(p, v) => scale_times(v, None, k),
            None => v.clone(),
        })
        .collect()
}

/// A node's values in the stored form, over `duration` seconds (its input's length, or 1 when
/// it isn't known): relative times in seconds, and every curve (its own or a cabled envelope)
/// as the breakpoints it sounds as.
pub fn node_to_preset(values: &[ParamValue], bank: &EnvelopeBank, duration: f64) -> Result<Vec<ParamValue>, String> {
    crate::engine::exec::resolve_values(values, bank, duration).map_err(|e| format!("{e:?}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::cdp::envelope_bank::{BankEnvelope, EnvelopeRef};
    use crate::engine::graph::ProcessLookup;

    fn def_with(params: Vec<ParamDef>) -> ProcessDef {
        let mut def = crate::model::cdp::catalog::CdpCatalog::load(None).0.process("modify_loudness_1").expect("Gain is in the catalog").clone();
        def.params = params;
        def
    }
    fn number_param() -> ParamDef {
        let mut p = def_base().params[0].clone();
        p.kind = ParamKind::Number { min: 0.0, max: 10.0, step: 0.1, default: 1.0, exponential: false, scale: crate::model::cdp::def::NumberScale::Plain, integer: false };
        p.curve_axis = CurveAxis::Selection;
        p.praat_drawn_curve = None;
        p.required_list = false;
        p.list_is_time_sequence = false;
        p.range_scales_with_input_duration = false;
        p
    }
    fn def_base() -> ProcessDef {
        crate::model::cdp::catalog::CdpCatalog::load(None).0.process("modify_loudness_1").expect("Gain is in the catalog").clone()
    }
    fn time_list_param() -> ParamDef {
        ParamDef { required_list: true, list_is_time_sequence: true, ..number_param() }
    }

    #[test]
    fn times_round_trip_through_a_node() {
        let def = def_with(vec![time_list_param(), number_param()]);
        let stored = vec![ParamValue::List(vec![0.5, 1.0, 2.0]), ParamValue::Breakpoints(vec![(0.0, 1.0), (4.0, 3.0)])];
        let node = preset_to_node(&def, &stored, Some(4.0), None);
        assert_eq!(node[0], ParamValue::RelativeTimes { value: Box::new(ParamValue::List(vec![0.125, 0.25, 0.5])), column: None });
        assert_eq!(node[1], ParamValue::Breakpoints(vec![(0.0, 1.0), (1.0, 3.0)]));
        let back = node_to_preset(&node, &EnvelopeBank::default(), 4.0).unwrap();
        assert_eq!(back[0], stored[0]);
    }

    #[test]
    fn a_preset_without_a_length_fits_the_input_else_ends_at_the_end() {
        let def = def_with(vec![time_list_param()]);
        let stored = vec![ParamValue::List(vec![1.0, 2.0])];
        let rel = |v: Vec<f64>| ParamValue::RelativeTimes { value: Box::new(ParamValue::List(v)), column: None };
        assert_eq!(preset_to_node(&def, &stored, None, Some(8.0))[0], rel(vec![0.125, 0.25]));
        assert_eq!(preset_to_node(&def, &stored, None, None)[0], rel(vec![0.5, 1.0]));
    }

    #[test]
    fn a_node_curve_is_stored_as_it_sounds() {
        let bank = EnvelopeBank { envelopes: vec![BankEnvelope { name: "own1_0".into(), points: vec![(0.0, 0.0), (1.0, 1.0)] }] };
        let r = EnvelopeRef { name: "own1_0".into(), min: 2.0, max: 4.0, invert: false };
        let stored = node_to_preset(&[ParamValue::EnvelopeRef(r)], &bank, 3.0).unwrap();
        assert_eq!(stored[0], ParamValue::Breakpoints(vec![(0.0, 2.0), (3.0, 4.0)]));
    }

    #[test]
    fn own_time_curves_are_left_alone() {
        let p = ParamDef { curve_axis: CurveAxis::Own, ..number_param() };
        let v = vec![ParamValue::Breakpoints(vec![(0.0, 1.0), (5.0, 2.0)])];
        assert_eq!(preset_to_node(&def_with(vec![p]), &v, Some(10.0), None), v);
    }
}
