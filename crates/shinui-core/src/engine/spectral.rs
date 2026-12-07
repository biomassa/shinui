//! Explicit spectral nodes: Analyse, spectral processes, Resynthesise.
//!
//! A spectral value is one `.ana` file per channel ("lane"), plus what the next node needs to
//! know about it: the FFT settings it was analysed with, and the sample rate and length of the
//! audio it came from. The jobs are built with the planners in `model::cdp::pipeline`
//! (`plan_analyse`, `plan_spectral_node`, `plan_resynthesise`) and run with the ordinary CDP
//! runner body, so every step is the same command line as in tui-wave's spectral paths. The
//! tests below check that against the real binaries:
//!
//! - Analyse → P → Resynthesise gives the same audio as `plan_job(P)` (`plan_ana`);
//! - Analyse → P1 → P2 → Resynthesise the same as `plan_ana_chain([P1, P2])`;
//! - two Analyses → a two-input process → Resynthesise the same as `plan_dual_ana`, including
//!   a mono input reused against a stereo one and the `spec grab` pre-pass.

use std::path::PathBuf;

use crate::cdp::runner::{Job as CdpJob, JobOutput as CdpOutput, JobPurpose};
use crate::model::cdp::def::{ParamValue, ProcessDef};
use crate::model::cdp::pipeline::{
    fill_spectral_inputs, plan_analyse, plan_resynthesise, plan_spectral_node, InputSpec, PlanError, PvocSettings,
    SpectralInputSpec,
};

/// Spectral data on a cable: one `.ana` file's bytes per lane.
#[derive(Debug, Clone, PartialEq)]
pub struct SpectralValue {
    pub lanes: Vec<Vec<u8>>,
    pub pvoc: PvocSettings,
    /// The analysed audio's sample rate and length in frames.
    pub sample_rate: u32,
    pub len_samples: usize,
}

impl SpectralValue {
    pub fn spec(&self) -> SpectralInputSpec {
        SpectralInputSpec { lanes: self.lanes.len(), sample_rate: self.sample_rate, len_samples: self.len_samples }
    }

    /// Bytes held, for the memory cache's budget.
    pub fn bytes(&self) -> u64 {
        self.lanes.iter().map(|l| l.len() as u64).sum()
    }
}

/// The CDP job for an Analyse node.
pub fn analyse_job(id: u64, cdp_dir: PathBuf, audio: &[Vec<f32>], sample_rate: u32, pvoc: PvocSettings, purpose: JobPurpose) -> CdpJob {
    let spec = InputSpec {
        head_tail_marks: Vec::new(),
        channels: audio.len(),
        sample_rate,
        len_samples: audio.first().map_or(0, Vec::len),
    };
    CdpJob {
        id,
        cdp_dir,
        planned: plan_analyse(&spec, &pvoc),
        inputs: vec![audio.to_vec()],
        input_sample_rate: sample_rate,
        purpose,
    }
}

/// An Analyse node's result.
pub fn analyse_value(out: CdpOutput, audio: &[Vec<f32>], sample_rate: u32, pvoc: PvocSettings) -> SpectralValue {
    SpectralValue { lanes: out.binary_outputs, pvoc, sample_rate, len_samples: audio.first().map_or(0, Vec::len) }
}

/// The CDP job for a spectral process node. The FFT settings are input A's (validation has
/// already refused inputs analysed differently).
pub fn spectral_job(
    id: u64,
    cdp_dir: PathBuf,
    def: &ProcessDef,
    values: &[ParamValue],
    inputs: &[&SpectralValue],
    purpose: JobPurpose,
) -> Result<CdpJob, PlanError> {
    let first = inputs.first().ok_or(PlanError::MissingInput)?;
    let specs: Vec<SpectralInputSpec> = inputs.iter().map(|v| v.spec()).collect();
    let mut planned = plan_spectral_node(def, values, &specs, &first.pvoc)?;
    let lanes: Vec<&[Vec<u8>]> = inputs.iter().map(|v| v.lanes.as_slice()).collect();
    fill_spectral_inputs(&mut planned, &lanes);
    Ok(CdpJob { id, cdp_dir, planned, inputs: Vec::new(), input_sample_rate: first.sample_rate, purpose })
}

/// A spectral process node's result: the new `.ana` files, described like input A.
pub fn spectral_value(out: CdpOutput, input_a: &SpectralValue) -> SpectralValue {
    SpectralValue { lanes: out.binary_outputs, ..input_a.clone() }
}

/// The CDP job for a Resynthesise node. Its result is ordinary audio (`results[0]`).
pub fn resynthesise_job(id: u64, cdp_dir: PathBuf, input: &SpectralValue, purpose: JobPurpose) -> CdpJob {
    let mut planned = plan_resynthesise(input.lanes.len());
    fill_spectral_inputs(&mut planned, &[input.lanes.as_slice()]);
    CdpJob { id, cdp_dir, planned, inputs: Vec::new(), input_sample_rate: input.sample_rate, purpose }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::cdp::pipeline::{plan_ana_chain, plan_job};
    use crate::model::cdp::CdpCatalog;
    use std::path::Path;
    use std::sync::atomic::AtomicBool;

    fn real_cdp_dir() -> Option<PathBuf> {
        if let Ok(dir) = std::env::var("SHINUI_CDP_DIR") {
            let path = PathBuf::from(dir);
            if crate::cdp::validate_cdp_dir(&path).is_ok() {
                return Some(path);
            }
        }
        let fallback = Path::new(crate::REPO_ROOT).join("cdp");
        crate::cdp::validate_cdp_dir(&fallback).ok().map(|_| fallback)
    }

    macro_rules! require_cdp {
        () => {
            match real_cdp_dir() {
                Some(dir) => dir,
                None => {
                    eprintln!("skipping: no real CDP install found (set SHINUI_CDP_DIR or place binaries in ./cdp)");
                    return;
                }
            }
        };
    }

    const RATE: u32 = 48_000;

    /// A harmonic tone with a little movement, so spectral processes have something to do.
    fn tone(frames: usize, hz: f32) -> Vec<f32> {
        (0..frames)
            .map(|i| {
                let t = i as f32 / RATE as f32;
                let env = 0.5 + 0.5 * (2.0 * std::f32::consts::PI * 1.5 * t).sin();
                env * (0.4 * (2.0 * std::f32::consts::PI * hz * t).sin() + 0.2 * (2.0 * std::f32::consts::PI * 2.0 * hz * t).sin())
            })
            .collect()
    }

    fn def(key: &str) -> ProcessDef {
        let (cat, _) = CdpCatalog::load(None);
        cat.processes.into_iter().find(|p| p.key == key).unwrap_or_else(|| panic!("{key} in catalog"))
    }

    fn defaults(d: &ProcessDef) -> Vec<ParamValue> {
        d.params.iter().map(|p| p.default_value()).collect()
    }

    fn run(job: CdpJob) -> CdpOutput {
        crate::cdp::runner::run_job(&job, &crossbeam_channel::unbounded().0, &AtomicBool::new(false))
            .unwrap_or_else(|e| panic!("CDP job failed: {e:?}"))
    }

    fn spec_of(audio: &[Vec<f32>]) -> InputSpec {
        InputSpec { head_tail_marks: vec![], channels: audio.len(), sample_rate: RATE, len_samples: audio[0].len() }
    }

    fn analyse(cdp: &Path, audio: &[Vec<f32>]) -> SpectralValue {
        let pvoc = PvocSettings::default();
        let out = run(analyse_job(1, cdp.to_path_buf(), audio, RATE, pvoc, JobPurpose::Preview));
        analyse_value(out, audio, RATE, pvoc)
    }

    fn resynth(cdp: &Path, v: &SpectralValue) -> Vec<Vec<f32>> {
        run(resynthesise_job(3, cdp.to_path_buf(), v, JobPurpose::Preview)).results.into_iter().next().unwrap()
    }

    fn process(cdp: &Path, d: &ProcessDef, values: &[ParamValue], inputs: &[&SpectralValue]) -> SpectralValue {
        let job = spectral_job(2, cdp.to_path_buf(), d, values, inputs, JobPurpose::Preview).unwrap();
        spectral_value(run(job), inputs[0])
    }

    fn reference(cdp: &Path, planned: crate::model::cdp::pipeline::PlannedJob, inputs: Vec<Vec<Vec<f32>>>) -> Vec<Vec<f32>> {
        let job = CdpJob { id: 9, cdp_dir: cdp.to_path_buf(), planned, inputs, input_sample_rate: RATE, purpose: JobPurpose::Preview };
        let out = run(job).results.into_iter().next().unwrap();
        // Guards against two empty results comparing equal.
        assert!(out.iter().all(|ch| ch.len() > RATE as usize / 2), "reference has audio");
        assert!(out.iter().flatten().any(|s| s.abs() > 1e-3), "reference is not silent");
        out
    }

    #[test]
    fn the_planner_names_inputs_per_inlet_and_lane_and_reuses_a_mono_input() {
        let comb = def("combine_mean_1");
        let a = SpectralInputSpec { lanes: 2, sample_rate: RATE, len_samples: 1000 };
        let b = SpectralInputSpec { lanes: 1, sample_rate: RATE, len_samples: 1000 };
        let planned = plan_spectral_node(&comb, &defaults(&comb), &[a, b], &PvocSettings::default()).unwrap();
        let names: Vec<&str> = planned.binary_input_files.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["in0_c1.ana", "in1_c1.ana", "in0_c2.ana"], "B's one lane is reused, written once");
        assert_eq!(planned.output_binary_files, ["out_c1.ana", "out_c2.ana"]);
        assert!(planned.steps.iter().all(|s| s.bin != "pvoc"), "no anal/synth inside a spectral node");
        assert_eq!(planned.source_len_samples, Some(1000));
    }

    #[test]
    fn the_planner_refuses_non_spectral_processes_and_wrong_input_counts() {
        let blur = def("blur_avrg");
        let one = SpectralInputSpec { lanes: 1, sample_rate: RATE, len_samples: 1000 };
        assert!(matches!(
            plan_spectral_node(&blur, &defaults(&blur), &[one, one], &PvocSettings::default()),
            Err(PlanError::InputCountMismatch { expected: 1, actual: 2 })
        ));
        let wav = def("distort_interact_1");
        assert!(matches!(
            plan_spectral_node(&wav, &defaults(&wav), &[one], &PvocSettings::default()),
            Err(PlanError::UnsupportedInV1 { .. })
        ));
    }

    #[test]
    fn spectral_inputs_are_filled_by_inlet_and_lane() {
        let mut planned = plan_resynthesise(2);
        let lanes = vec![vec![1u8, 2], vec![3u8]];
        fill_spectral_inputs(&mut planned, &[lanes.as_slice()]);
        assert_eq!(planned.binary_input_files, vec![("in0_c1.ana".to_string(), vec![1, 2]), ("in0_c2.ana".to_string(), vec![3])]);
    }

    #[test]
    fn analyse_process_resynthesise_matches_the_single_process_planner() {
        let cdp = require_cdp!();
        let audio = vec![tone(RATE as usize, 220.0), tone(RATE as usize, 330.0)];
        let blur = def("blur_avrg");
        let values = defaults(&blur);

        let ana = analyse(&cdp, &audio);
        assert_eq!(ana.lanes.len(), 2);
        let blurred = process(&cdp, &blur, &values, &[&ana]);
        let nodes = resynth(&cdp, &blurred);

        let planned = plan_job(&blur, &values, &[spec_of(&audio)], &PvocSettings::default()).unwrap();
        assert_eq!(nodes, reference(&cdp, planned, vec![audio]));
    }

    #[test]
    fn two_spectral_nodes_match_the_merged_chain_planner_including_window_count_params() {
        let cdp = require_cdp!();
        let audio = vec![tone(RATE as usize, 180.0)];
        let avrg = def("blur_avrg");
        let blur = def("blur_blur"); // a parameter in percent of the analysis window count
        let (va, vb) = (defaults(&avrg), defaults(&blur));

        let ana = analyse(&cdp, &audio);
        let one = process(&cdp, &avrg, &va, &[&ana]);
        let two = process(&cdp, &blur, &vb, &[&one]);
        let nodes = resynth(&cdp, &two);

        let planned = plan_ana_chain(&[(&avrg, &va), (&blur, &vb)], &spec_of(&audio), &PvocSettings::default()).unwrap();
        assert_eq!(nodes, reference(&cdp, planned, vec![audio]));
    }

    #[test]
    fn a_two_input_spectral_node_matches_the_dual_planner_with_a_mono_input_reused() {
        let cdp = require_cdp!();
        let a = vec![tone(RATE as usize, 220.0), tone(RATE as usize, 275.0)];
        let b = vec![tone(RATE as usize, 440.0)]; // mono against stereo
        let comb = def("combine_mean_1");
        let values = defaults(&comb);

        let (ana_a, ana_b) = (analyse(&cdp, &a), analyse(&cdp, &b));
        let mixed = process(&cdp, &comb, &values, &[&ana_a, &ana_b]);
        assert_eq!(mixed.lanes.len(), 2);
        let nodes = resynth(&cdp, &mixed);

        let planned = plan_job(&comb, &values, &[spec_of(&a), spec_of(&b)], &PvocSettings::default()).unwrap();
        assert_eq!(nodes, reference(&cdp, planned, vec![a, b]));
    }

    #[test]
    fn the_spec_grab_prepass_matches_the_dual_planner() {
        let cdp = require_cdp!();
        let a = vec![tone(RATE as usize, 220.0)];
        let b = vec![tone(RATE as usize, 330.0)];
        let glide = def("morph_glide");
        assert!(glide.spec_grab_prepass);
        let values = defaults(&glide);

        let (ana_a, ana_b) = (analyse(&cdp, &a), analyse(&cdp, &b));
        let nodes = resynth(&cdp, &process(&cdp, &glide, &values, &[&ana_a, &ana_b]));

        let planned = plan_job(&glide, &values, &[spec_of(&a), spec_of(&b)], &PvocSettings::default()).unwrap();
        assert_eq!(nodes, reference(&cdp, planned, vec![a, b]));
    }
}
