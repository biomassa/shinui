//! The sound's pitch track, for curve-only parameters that want it (`CurveAxis::PitchTrack`:
//! Psow, Pitch Alternate Harmonics / Octave Move, Tweet). CDP says these need the real detected
//! pitch of the same sound, so the panel seeds them with this (decided 2026-12-07).
//!
//! Runs `pvoc anal` → `repitch getpitch` → `repitch pchtotext` on the first channel of the
//! selection (`pipeline::plan_extract_pitch_curve`), outside the engine's pool: it's one short
//! job per opened process, and its result isn't a node value.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use crate::cdp::runner::{run_job, Job, JobPurpose};
use crate::model::cdp::{plan_extract_pitch_curve, PvocSettings};

const NO_PITCH: &str = "No pitch was found in the selection.";

/// `(seconds, Hz)` pairs; frames CDP found no pitch in come back as 0 (the "silence gap"
/// these processes accept), the rest are clamped into `min..=max`.
pub fn detect_pitch(cdp_dir: &Path, channels: &[Vec<f32>], sample_rate: u32, min: f64, max: f64) -> Result<Vec<(f64, f64)>, String> {
    crate::cdp::validate_cdp_dir(cdp_dir).map_err(|e| e.to_string())?;
    let first = channels.first().ok_or("no audio")?.clone();
    let job = Job {
        id: 0,
        cdp_dir: cdp_dir.to_path_buf(),
        planned: plan_extract_pitch_curve(&PvocSettings::default()),
        inputs: vec![vec![first]],
        input_sample_rate: sample_rate,
        purpose: JobPurpose::Preview,
    };
    let (tx, _rx) = crossbeam_channel::unbounded();
    let out = run_job(&job, &tx, &AtomicBool::new(false)).map_err(|e| {
        let text = format!("{e:?}");
        if text.contains("No valid pitch") { NO_PITCH.to_string() } else { text }
    })?;
    let points = out.curve_points.ok_or("pitch extraction returned no curve")?;
    let cleaned: Vec<(f64, f64)> = points.into_iter().map(|(t, hz)| (t, if hz > 0.0 { hz.clamp(min, max) } else { 0.0 })).collect();
    if !cleaned.iter().any(|&(_, hz)| hz > 0.0) {
        return Err(NO_PITCH.into());
    }
    Ok(cleaned)
}

/// Runs a curve → curve transform (CDP's repitch family) on `points`, baked into `template`
/// (the curve's CDP pitch file). Returns the new points and pitch file (M1′ L).
pub fn transform_curve(
    cdp_dir: &Path,
    def: &crate::model::cdp::ProcessDef,
    values: &[crate::model::cdp::ParamValue],
    template: &[u8],
    points: &[(f64, f64)],
) -> Result<(Vec<(f64, f64)>, Vec<u8>), String> {
    crate::cdp::validate_cdp_dir(cdp_dir).map_err(|e| e.to_string())?;
    let planned = crate::model::cdp::pipeline::plan_curve_transform_job(def, values, template, points).map_err(|e| format!("{e:?}"))?;
    let job = Job { id: 0, cdp_dir: cdp_dir.to_path_buf(), planned, inputs: Vec::new(), input_sample_rate: 44_100, purpose: JobPurpose::Preview };
    let (tx, _rx) = crossbeam_channel::unbounded();
    let out = run_job(&job, &tx, &AtomicBool::new(false)).map_err(|e| crate::engine::messages::describe(&crate::engine::exec::NodeError::Cdp(e)).0)?;
    let points = out.curve_points.ok_or("the transform returned no curve")?;
    Ok((points, out.curve_binary_template.unwrap_or_else(|| template.to_vec())))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn real_cdp_dir() -> Option<std::path::PathBuf> {
        let dir = std::env::var("SHINUI_CDP_DIR").map(std::path::PathBuf::from).unwrap_or_else(|_| Path::new(crate::REPO_ROOT).join("cdp"));
        crate::cdp::validate_cdp_dir(&dir).ok().map(|_| dir)
    }

    /// A detected track drives Psow Stretch for real.
    #[test]
    fn a_detected_pitch_track_runs_psow() {
        let Some(cdp) = real_cdp_dir() else {
            eprintln!("skipping: no real CDP install");
            return;
        };
        // A 220 Hz tone with eight harmonics: CDP's pitch tracker finds nothing in a pure sine.
        let sr = 44_100u32;
        let tone: Vec<f32> = (0..sr as usize)
            .map(|n| (1..=8).map(|h| (2.0 * std::f32::consts::PI * 220.0 * h as f32 * n as f32 / sr as f32).sin() / h as f32).sum::<f32>() * 0.3)
            .collect();
        let doc = crate::model::document::Document { channels: vec![tone].into(), sample_rate: sr, ..Default::default() };
        let points = detect_pitch(&cdp, &doc.channels.to_vec(), doc.sample_rate, 20.0, 10000.0).unwrap();
        assert!(points.len() > 4, "{points:?}");
        let mut hz: Vec<f64> = points.iter().map(|p| p.1).filter(|&h| h > 0.0).collect();
        hz.sort_by(f64::total_cmp);
        assert!((hz[hz.len() / 2] - 220.0).abs() < 10.0, "{hz:?}");
        let cat = crate::model::cdp::CdpCatalog::load(None).0;
        let def = cat.processes.iter().find(|p| p.key == "psow_stretch").unwrap();
        let (_, mut values) = crate::engine::forms::form_for(def, Some(&doc), Some((0, doc.channels[0].len())));
        let i = def.params.iter().position(|p| p.required_envelope).unwrap();
        values[i] = crate::model::cdp::ParamValue::Breakpoints(points);
        let input = crate::model::cdp::InputSpec { channels: 1, sample_rate: doc.sample_rate, len_samples: doc.channels[0].len(), head_tail_marks: Vec::new() };
        let planned = crate::model::cdp::plan_job(def, &values, &[input], &PvocSettings::default()).unwrap();
        let job = Job { id: 1, cdp_dir: cdp, planned, inputs: vec![doc.channels.to_vec()], input_sample_rate: doc.sample_rate, purpose: JobPurpose::Preview };
        let (tx, _rx) = crossbeam_channel::unbounded();
        let out = run_job(&job, &tx, &AtomicBool::new(false)).unwrap();
        assert!(!out.results.is_empty() && !out.results[0].is_empty() && !out.results[0][0].is_empty());
    }
}
