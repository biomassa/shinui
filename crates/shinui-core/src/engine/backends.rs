//! Adapters that run the existing backend job bodies inside a pool task.
//!
//! The bodies are unchanged from the one-thread runners (`cdp::runner`, `praat::runner`,
//! `airwindows::runner`): they make their own temp folder, poll a cancel flag and kill their
//! child process when it is set. Here they get the task's per-job flag instead of a runner-wide
//! one, and their progress goes to the pool's progress channel.
//!
//! Building the jobs (planning, input gathering) is the scheduler's part (M1 step 7).

use std::thread;

use crossbeam_channel::unbounded;

use crate::cdp::runner::{run_catching, CdpError, CdpEvent, Job as CdpJob, JobOutput as CdpOutput};
use crate::engine::pool::TaskCtx;
use crate::praat::runner::PraatJobOutput;
use crate::praat::{PraatError, PraatJob};

/// Runs a planned CDP job. Each step start is reported as progress ("step label", i/n).
pub fn run_cdp(job: &CdpJob, ctx: &TaskCtx) -> Result<CdpOutput, CdpError> {
    let (tx, rx) = unbounded::<CdpEvent>();
    thread::scope(|s| {
        let forward = s.spawn(|| {
            for ev in rx {
                if let CdpEvent::StepStarted { index, total, label, .. } = ev {
                    let fraction = (total > 0).then(|| index as f32 / total as f32);
                    ctx.progress(label, fraction);
                }
            }
        });
        let result = run_catching(
            || crate::cdp::runner::run_job(job, &tx, ctx.cancel_flag()),
            |message| CdpError::Panicked { message },
        );
        drop(tx);
        let _ = forward.join();
        result
    })
}

/// Runs a planned Praat job. Passing its time limit is reported as overdue, never a stop.
pub fn run_praat(job: &PraatJob, ctx: &TaskCtx) -> Result<PraatJobOutput, PraatError> {
    ctx.progress(job.planned.label.clone(), None);
    run_catching(
        || crate::praat::runner::run_job(job, ctx.cancel_flag(), &|seconds| ctx.overdue(seconds)),
        |message| PraatError::Panicked { message },
    )
}

/// Runs an Airwindows render (in-process, no external program).
pub fn run_airwindows(
    job: &crate::airwindows::runner::Job,
    ctx: &TaskCtx,
) -> Result<crate::airwindows::runner::JobOutput, crate::airwindows::runner::Error> {
    ctx.progress(job.label.clone(), None);
    run_catching(
        || crate::airwindows::runner::run_job(job, ctx.cancel_flag()),
        crate::airwindows::runner::Error::Panicked,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cdp::runner::JobPurpose;
    use crate::engine::pool::{JobId, PoolEvent, TaskOutcome, WorkerPool};
    use crate::model::cdp::pipeline::{plan_job, InputSpec, PvocSettings};
    use crate::model::cdp::{CdpCatalog, ParamValue};
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    fn sine(frames: usize, rate: u32, hz: f32) -> Vec<f32> {
        (0..frames).map(|i| 0.5 * (2.0 * std::f32::consts::PI * hz * i as f32 / rate as f32).sin()).collect()
    }

    fn wait<T: Send + 'static>(pool: &WorkerPool<T>, n: usize) -> Vec<TaskOutcome<T>> {
        let mut out = Vec::new();
        while out.len() < n {
            match pool.events().recv_timeout(Duration::from_secs(120)).expect("task finished in time") {
                PoolEvent::Finished { outcome, .. } => out.push(outcome),
                _ => {}
            }
        }
        out
    }

    #[test]
    fn airwindows_renders_in_parallel_on_the_pool_and_matches_a_serial_render_within_dither() {
        // Density, not a reverb: a reverb's feedback grows the random dither into audible
        // differences between any two renders (see airwindows/CLAUDE.md), serial or not.
        let index = crate::airwindows::find_by_name("Density").expect("Density is compiled in");
        let job = |id| crate::airwindows::runner::Job {
            id,
            plugin_index: index,
            values: vec![0.5; 8],
            input: vec![sine(24_000, 48_000, 220.0), sine(24_000, 48_000, 330.0)],
            sample_rate: 48_000,
            purpose: JobPurpose::Preview,
            label: "test".into(),
        };
        let serial = crate::airwindows::runner::run_job(&job(0), &std::sync::atomic::AtomicBool::new(false)).unwrap();
        let pool = WorkerPool::new(4);
        for i in 1..=4 {
            let j = job(i);
            pool.submit(JobId(i), None, move |ctx| run_airwindows(&j, ctx));
        }
        for outcome in wait(&pool, 4) {
            let TaskOutcome::Done(Ok(out)) = outcome else { panic!("render failed: {outcome:?}") };
            // Airwindows seeds its dither from `rand()`, so renders differ by ~1e-8 (about
            // -145 dBFS; see airwindows/CLAUDE.md). Compare the audio both renders have.
            assert_eq!(out.result.len(), serial.result.len());
            for (a, b) in out.result.iter().zip(&serial.result) {
                let n = a.len().min(b.len());
                assert!(n >= 24_000, "at least the processed input is there");
                let worst = a[..n].iter().zip(&b[..n]).map(|(x, y)| (x - y).abs()).fold(0.0f32, f32::max);
                assert!(worst < 1e-6, "differs by {worst}");
            }
        }
    }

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

    /// Runs only where CDP is installed (as `./cdp` in this checkout), like the runner's own tests.
    #[test]
    fn cdp_jobs_run_in_parallel_report_progress_and_cancel_per_job() {
        let Some(cdp_dir) = real_cdp_dir() else {
            eprintln!("skipping: no real CDP install found (set SHINUI_CDP_DIR or place binaries in ./cdp)");
            return;
        };
        let (catalog, _) = CdpCatalog::load(None);
        let def = catalog.processes.iter().find(|p| p.key == "blur_avrg").unwrap().clone();
        let values: Vec<ParamValue> = def.params.iter().map(|p| p.default_value()).collect();
        let frames = 48_000;
        let spec = InputSpec { head_tail_marks: vec![], channels: 2, sample_rate: 48_000, len_samples: frames };
        let make = |id| CdpJob {
            id,
            cdp_dir: cdp_dir.clone(),
            planned: plan_job(&def, &values, &[spec.clone()], &PvocSettings::default()).unwrap(),
            inputs: vec![vec![sine(frames, 48_000, 220.0), sine(frames, 48_000, 440.0)]],
            input_sample_rate: 48_000,
            purpose: JobPurpose::Preview,
        };

        let pool = WorkerPool::new(4);
        for i in 1..=4 {
            let j = make(i);
            pool.submit(JobId(i), None, move |ctx| run_cdp(&j, ctx));
        }
        let outs = wait(&pool, 4);
        let mut first: Option<Vec<Vec<f32>>> = None;
        for o in outs {
            let TaskOutcome::Done(Ok(out)) = o else { panic!("cdp job failed: {o:?}") };
            let result = out.results.into_iter().next().unwrap();
            match &first {
                None => first = Some(result),
                Some(f) => assert_eq!(&result, f, "parallel runs give identical audio"),
            }
        }
        assert!(pool.progress().try_iter().any(|e| matches!(e, PoolEvent::Progress { .. })), "step progress was reported");

        // Cancel one job while it runs; a second job is unaffected.
        let slow = make(10);
        let other = make(11);
        pool.submit(JobId(10), None, move |ctx| run_cdp(&slow, ctx));
        pool.submit(JobId(11), None, move |ctx| run_cdp(&other, ctx));
        pool.cancel(JobId(10));
        let mut cancelled = 0;
        let mut ok = 0;
        while cancelled + ok < 2 {
            if let PoolEvent::Finished { job, outcome, .. } = pool.events().recv_timeout(Duration::from_secs(120)).unwrap() {
                match (job, outcome) {
                    (JobId(10), TaskOutcome::Cancelled | TaskOutcome::Done(Err(CdpError::Cancelled))) => cancelled += 1,
                    (JobId(11), TaskOutcome::Done(Ok(_))) => ok += 1,
                    (job, outcome) => panic!("unexpected {job:?}: {outcome:?}"),
                }
            }
        }
    }
}
