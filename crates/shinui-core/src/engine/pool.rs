//! The worker pool: runs node tasks in parallel, with per-job cancel and exclusive lanes.
//!
//! See `docs/executor-design.md` §5.2–5.3.
//!
//! - **Slots.** At most `slots` tasks run at once (default: CPU cores − 1, at least 1). The
//!   count can change while tasks run; extra threads are started when it grows, and surplus
//!   threads sit idle when it shrinks.
//! - **Per-job cancel.** Each job has its own cancel flag, handed to its tasks. The existing
//!   runner bodies (CDP, Praat, Airwindows) already poll a flag and kill their child process,
//!   so cancelling a job stops only that job's work. Its queued tasks are dropped and reported
//!   as cancelled.
//! - **Exclusive lanes.** A task may name a lane; at most one task per lane runs at a time.
//!   Praat scripts that write to places every Praat run shares (Praat's temp folder, which is
//!   the home folder on Linux; the prefs folder; the script's own folder) run in one lane, so
//!   they never overlap (§5.3, decided 2026-12-07). Other tasks run freely.
//! - **Panics** in a task are caught and reported, and the worker carries on.
//!
//! The pool knows nothing about processes: a task is a closure that returns `T`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use crossbeam_channel::{unbounded, Receiver, Sender};

/// A render request. Every task belongs to one; cancelling it cancels all of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct JobId(pub u64);

/// One unit of work in the pool (one node run).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TaskId(pub u64);

/// The lane Praat scripts with shared writes run in.
pub const PRAAT_SHARED_LANE: &str = "praat-shared-writes";

/// What a running task can see and report.
#[derive(Clone)]
pub struct TaskCtx {
    pub job: JobId,
    pub task: TaskId,
    cancel: Arc<AtomicBool>,
    events: Sender<PoolEvent<()>>,
}

impl TaskCtx {
    /// The job's cancel flag, for runner bodies that poll one.
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancel
    }

    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    /// A step label and, when known, how far along the task is (0–1).
    pub fn progress(&self, label: impl Into<String>, fraction: Option<f32>) {
        let _ = self.events.send(PoolEvent::Progress { job: self.job, task: self.task, label: label.into(), fraction });
    }

    /// The task has run longer than usual (Praat's time limit). A warning, never a stop.
    pub fn overdue(&self, seconds: u64) {
        let _ = self.events.send(PoolEvent::Overdue { job: self.job, task: self.task, seconds });
    }
}

/// How a task ended.
#[derive(Debug)]
pub enum TaskOutcome<T> {
    Done(T),
    /// Cancelled before it started. A task that was already running reports whatever its own
    /// body returns when it sees the flag (the runners return their own "cancelled" error).
    Cancelled,
    Panicked(String),
}

#[derive(Debug)]
pub enum PoolEvent<T> {
    Started { job: JobId, task: TaskId },
    Progress { job: JobId, task: TaskId, label: String, fraction: Option<f32> },
    Overdue { job: JobId, task: TaskId, seconds: u64 },
    Finished { job: JobId, task: TaskId, outcome: TaskOutcome<T> },
}

type Work<T> = Box<dyn FnOnce(&TaskCtx) -> T + Send>;

struct Queued<T> {
    job: JobId,
    task: TaskId,
    lane: Option<String>,
    work: Work<T>,
}

struct State<T> {
    queue: VecDeque<Queued<T>>,
    slots: usize,
    threads: usize,
    running: usize,
    busy_lanes: HashSet<String>,
    cancels: HashMap<JobId, Arc<AtomicBool>>,
    next_task: u64,
    shutdown: bool,
}

struct Shared<T> {
    state: Mutex<State<T>>,
    wake: Condvar,
    events: Sender<PoolEvent<T>>,
    /// Progress and overdue reports from inside tasks, which don't carry `T`.
    side: Sender<PoolEvent<()>>,
}

pub struct WorkerPool<T: Send + 'static> {
    shared: Arc<Shared<T>>,
    events: Receiver<PoolEvent<T>>,
    side: Receiver<PoolEvent<()>>,
}

/// CPU cores − 1, at least 1: leaves a core for the UI and playback.
pub fn default_slots() -> usize {
    thread::available_parallelism().map_or(1, |n| n.get()).saturating_sub(1).max(1)
}

impl<T: Send + 'static> WorkerPool<T> {
    pub fn new(slots: usize) -> Self {
        let (tx, rx) = unbounded();
        let (side_tx, side_rx) = unbounded();
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                queue: VecDeque::new(),
                slots: slots.max(1),
                threads: 0,
                running: 0,
                busy_lanes: HashSet::new(),
                cancels: HashMap::new(),
                next_task: 0,
                shutdown: false,
            }),
            wake: Condvar::new(),
            events: tx,
            side: side_tx,
        });
        let pool = Self { shared, events: rx, side: side_rx };
        pool.spawn_up_to_slots();
        pool
    }

    /// Finished tasks and lifecycle events.
    pub fn events(&self) -> &Receiver<PoolEvent<T>> {
        &self.events
    }

    /// Progress and overdue reports from running tasks.
    pub fn progress(&self) -> &Receiver<PoolEvent<()>> {
        &self.side
    }

    pub fn slots(&self) -> usize {
        self.shared.state.lock().unwrap().slots
    }

    pub fn set_slots(&self, slots: usize) {
        self.shared.state.lock().unwrap().slots = slots.max(1);
        self.spawn_up_to_slots();
        self.shared.wake.notify_all();
    }

    /// Queues a task for `job`. `lane`: at most one task per lane runs at a time.
    pub fn submit(&self, job: JobId, lane: Option<&str>, work: impl FnOnce(&TaskCtx) -> T + Send + 'static) -> TaskId {
        let mut st = self.shared.state.lock().unwrap();
        st.next_task += 1;
        let task = TaskId(st.next_task);
        st.cancels.entry(job).or_insert_with(|| Arc::new(AtomicBool::new(false)));
        st.queue.push_back(Queued { job, task, lane: lane.map(str::to_string), work: Box::new(work) });
        drop(st);
        self.shared.wake.notify_one();
        task
    }

    /// Cancels `job`: its queued tasks are dropped (reported as cancelled) and its running
    /// tasks see their flag. Other jobs are not affected.
    pub fn cancel(&self, job: JobId) {
        let mut st = self.shared.state.lock().unwrap();
        if let Some(flag) = st.cancels.get(&job) {
            flag.store(true, Ordering::Relaxed);
        }
        let (dropped, kept): (Vec<_>, Vec<_>) = st.queue.drain(..).partition(|q| q.job == job);
        st.queue = kept.into();
        drop(st);
        for q in dropped {
            let _ = self.shared.events.send(PoolEvent::Finished { job: q.job, task: q.task, outcome: TaskOutcome::Cancelled });
        }
    }

    /// Forgets `job`'s cancel flag once the caller has no more tasks to submit for it.
    pub fn release_job(&self, job: JobId) {
        self.shared.state.lock().unwrap().cancels.remove(&job);
    }

    fn spawn_up_to_slots(&self) {
        let mut st = self.shared.state.lock().unwrap();
        while st.threads < st.slots {
            st.threads += 1;
            let shared = Arc::clone(&self.shared);
            thread::Builder::new()
                .name("shinui-worker".into())
                .spawn(move || worker(shared))
                .expect("spawn worker thread");
        }
    }
}

impl<T: Send + 'static> Drop for WorkerPool<T> {
    fn drop(&mut self) {
        let mut st = self.shared.state.lock().unwrap();
        st.shutdown = true;
        for flag in st.cancels.values() {
            flag.store(true, Ordering::Relaxed);
        }
        drop(st);
        self.shared.wake.notify_all();
    }
}

fn worker<T: Send + 'static>(shared: Arc<Shared<T>>) {
    loop {
        let (q, cancel) = {
            let mut st = shared.state.lock().unwrap();
            loop {
                if st.shutdown {
                    return;
                }
                if st.running < st.slots {
                    let pick = st.queue.iter().position(|q| q.lane.as_ref().is_none_or(|l| !st.busy_lanes.contains(l)));
                    if let Some(i) = pick {
                        let q = st.queue.remove(i).unwrap();
                        st.running += 1;
                        if let Some(l) = &q.lane {
                            st.busy_lanes.insert(l.clone());
                        }
                        let cancel = st.cancels.entry(q.job).or_insert_with(|| Arc::new(AtomicBool::new(false))).clone();
                        break (q, cancel);
                    }
                }
                st = shared.wake.wait(st).unwrap();
            }
        };

        let Queued { job, task, lane, work } = q;
        let outcome = if cancel.load(Ordering::Relaxed) {
            TaskOutcome::Cancelled
        } else {
            let _ = shared.events.send(PoolEvent::Started { job, task });
            let ctx = TaskCtx { job, task, cancel, events: shared.side.clone() };
            match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| work(&ctx))) {
                Ok(v) => TaskOutcome::Done(v),
                Err(payload) => TaskOutcome::Panicked(
                    payload
                        .downcast_ref::<&str>()
                        .map(|s| s.to_string())
                        .or_else(|| payload.downcast_ref::<String>().cloned())
                        .unwrap_or_else(|| "unknown panic".into()),
                ),
            }
        };

        {
            let mut st = shared.state.lock().unwrap();
            st.running -= 1;
            if let Some(l) = &lane {
                st.busy_lanes.remove(l);
            }
        }
        shared.wake.notify_all();
        let _ = shared.events.send(PoolEvent::Finished { job, task, outcome });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::time::{Duration, Instant};

    /// Collects `n` Finished events, failing after a timeout.
    fn finished<T: Send + 'static>(pool: &WorkerPool<T>, n: usize) -> Vec<(JobId, TaskId, TaskOutcome<T>)> {
        let mut out = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(10);
        while out.len() < n {
            let left = deadline.saturating_duration_since(Instant::now());
            match pool.events().recv_timeout(left) {
                Ok(PoolEvent::Finished { job, task, outcome }) => out.push((job, task, outcome)),
                Ok(_) => {}
                Err(_) => panic!("timed out with {} of {n} finished", out.len()),
            }
        }
        out
    }

    /// A task that records how many tasks run at once (overall and in its lane) and sleeps.
    fn counting(live: Arc<AtomicUsize>, peak: Arc<AtomicUsize>) -> impl FnOnce(&TaskCtx) -> () + Send + 'static {
        move |_| {
            let now = live.fetch_add(1, Ordering::SeqCst) + 1;
            peak.fetch_max(now, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(40));
            live.fetch_sub(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn never_runs_more_tasks_than_slots() {
        let pool: WorkerPool<()> = WorkerPool::new(3);
        let (live, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        for _ in 0..12 {
            pool.submit(JobId(1), None, counting(live.clone(), peak.clone()));
        }
        finished(&pool, 12);
        assert_eq!(peak.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn a_lane_runs_one_task_at_a_time_while_others_run_freely() {
        let pool: WorkerPool<()> = WorkerPool::new(4);
        let (lane_live, lane_peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (all_live, all_peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        for _ in 0..4 {
            pool.submit(JobId(1), Some(PRAAT_SHARED_LANE), counting(lane_live.clone(), lane_peak.clone()));
            pool.submit(JobId(2), None, counting(all_live.clone(), all_peak.clone()));
        }
        finished(&pool, 8);
        assert_eq!(lane_peak.load(Ordering::SeqCst), 1);
        assert!(all_peak.load(Ordering::SeqCst) >= 2, "free tasks still ran side by side");
    }

    #[test]
    fn cancelling_a_job_drops_its_queue_and_flags_its_running_task_only() {
        let pool: WorkerPool<&'static str> = WorkerPool::new(1);
        let started = Arc::new(AtomicBool::new(false));
        let s = started.clone();
        pool.submit(JobId(1), None, move |ctx| {
            s.store(true, Ordering::SeqCst);
            while !ctx.cancelled() {
                thread::sleep(Duration::from_millis(2));
            }
            "saw cancel"
        });
        pool.submit(JobId(1), None, |_| "should not run");
        pool.submit(JobId(2), None, |ctx| if ctx.cancelled() { "wrongly cancelled" } else { "other job ran" });
        while !started.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(2));
        }
        pool.cancel(JobId(1));
        let mut results: Vec<String> = finished(&pool, 3)
            .into_iter()
            .map(|(job, _, o)| match o {
                TaskOutcome::Done(s) => format!("{}:{s}", job.0),
                TaskOutcome::Cancelled => format!("{}:cancelled", job.0),
                TaskOutcome::Panicked(m) => format!("{}:panic {m}", job.0),
            })
            .collect();
        results.sort();
        assert_eq!(results, vec!["1:cancelled", "1:saw cancel", "2:other job ran"]);
    }

    #[test]
    fn a_panicking_task_is_reported_and_the_worker_carries_on() {
        let pool: WorkerPool<u8> = WorkerPool::new(1);
        pool.submit(JobId(1), None, |_| panic!("boom"));
        pool.submit(JobId(1), None, |_| 7);
        let out = finished(&pool, 2);
        assert!(matches!(&out[0].2, TaskOutcome::Panicked(m) if m == "boom"));
        assert!(matches!(out[1].2, TaskOutcome::Done(7)));
    }

    #[test]
    fn more_slots_take_effect_while_work_is_queued() {
        let pool: WorkerPool<()> = WorkerPool::new(1);
        let (live, peak) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        for _ in 0..8 {
            pool.submit(JobId(1), None, counting(live.clone(), peak.clone()));
        }
        pool.set_slots(4);
        finished(&pool, 8);
        assert!(peak.load(Ordering::SeqCst) > 1);
        assert!(peak.load(Ordering::SeqCst) <= 4);
    }

    #[test]
    fn progress_reports_reach_the_progress_channel() {
        let pool: WorkerPool<()> = WorkerPool::new(1);
        pool.submit(JobId(3), None, |ctx| {
            ctx.progress("pvoc anal", Some(0.5));
            ctx.overdue(120);
        });
        finished(&pool, 1);
        let got: Vec<_> = pool.progress().try_iter().collect();
        assert!(matches!(&got[0], PoolEvent::Progress { job: JobId(3), label, fraction: Some(f), .. } if label == "pvoc anal" && *f == 0.5));
        assert!(matches!(&got[1], PoolEvent::Overdue { seconds: 120, .. }));
    }

    #[test]
    fn default_slots_leaves_a_core_free() {
        let n = thread::available_parallelism().map_or(1, |n| n.get());
        assert_eq!(default_slots(), n.saturating_sub(1).max(1));
    }
}
