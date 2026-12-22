//! The engine: renders graphs on the worker pool, through the node cache, and delivers results.
//!
//! See `docs/executor-design.md` §5–§8.
//!
//! **Renders and runs.** A render is one request (an Apply, a preview, a patch render) and has
//! a [`JobId`]. Each node that has to be computed becomes a *run* on the pool. Runs are keyed by
//! the node's cache key, so two renders that need the same node share one run. Each run has its
//! own pool ID and so its own cancel flag: cancelling a render removes it from its runs' waiting
//! lists and stops only the runs nobody else waits for. Auto-preview depends on this: a new
//! preview replaces the last one but reuses its upstream runs.
//!
//! **Cache.** Before running a node the scheduler looks in the memory cache, then on disk (a
//! disk hit is loaded on the pool, so it never blocks). A finished run is written to disk by
//! its own task and kept in memory.
//!
//! **Buffers.** The engine owns the open buffers. Input nodes read a snapshot taken when the
//! render starts (samples, range, generation); the samples are shared, never copied under the
//! lock. Results are spliced or opened as buffers under the same lock the UI reads with, so a
//! waveform never sees new samples with an old pyramid.
//!
//! **Delivery.** A result spliced into a selection must find the buffer as it was snapshotted
//! (same generation) and at the same sample rate; otherwise the engine keeps the result and asks
//! (`NeedsDecision`): open it as a new buffer, or discard it.
//!
//! Lock order, everywhere: `sched`, then `buffers`, then caches. `render()` reads buffers before
//! taking `sched`, never while holding it.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;

use crossbeam_channel::{select, unbounded, Receiver, Sender};

use crate::cdp::runner::JobPurpose;
use std::collections::VecDeque;

use crate::engine::apply::{build_apply, ApplyError, ApplyRequest};
use crate::engine::buffers::{BufferId, BufferStore};
use crate::engine::cache::{compute_keys, hash_audio, CacheKey, DiskCache, KeyContext, KeyHasher, MemoryLru};
use crate::engine::exec::{NodeError, NodeExecutor, NodeTask};
use crate::engine::graph::{Graph, GraphError, InputSource, NodeId, NodeKind, OutputDest, Ports, Validation};
use crate::engine::patch::{Patch, PatchProblem};
use crate::engine::pool::{JobId, PoolEvent, TaskOutcome, WorkerPool};
use crate::engine::value::{self, AudioValue, NodeOutput, SideOutputs, Value};
use crate::model::cdp::def::Backend;
use crate::model::cdp::CdpCatalog;
use crate::model::document::Document;

// ------------------------------------------------------------------------------ public types

#[derive(Debug, Clone, PartialEq)]
pub struct EngineConfig {
    /// The disk cache folder; `None` keeps results in memory only.
    pub cache_root: Option<PathBuf>,
    pub disk_limit: u64,
    pub memory_limit: u64,
    pub slots: usize,
    /// Identity strings of the external programs, part of every key that uses them (§6.1).
    pub cdp_identity: String,
    pub praat_identity: String,
}

/// How a spliced result goes into its buffer's history.
#[derive(Debug, Clone, PartialEq)]
pub struct SpliceInfo {
    /// The undo label, chosen by the caller (it is user-visible text).
    pub label: String,
    /// `commands::cdp::timing_tolerance` for the process: how far the result's length may
    /// differ from the range before markers inside it are scaled rather than kept.
    pub tolerance: usize,
}

#[derive(Debug, Clone)]
pub struct RenderRequest {
    pub graph: Graph,
    /// Output nodes to deliver, or (for a preview / "listen here") any nodes whose results are
    /// wanted in the cache.
    pub targets: Vec<NodeId>,
    pub purpose: JobPurpose,
    /// Shown in the jobs list. Chosen by the caller (user-visible text).
    pub label: String,
    pub splice: SpliceInfo,
    /// The name given to a result opened as a new buffer (several results: numbered " 1", " 2"…).
    pub result_name: String,
}

#[derive(Debug)]
pub enum RenderError {
    Invalid(Vec<GraphError>),
    /// An Input node's buffer isn't open, or the input is unassigned.
    MissingInput(NodeId),
    /// An Input node's buffer is streamed from disk (over the memory limit): its samples aren't
    /// in memory to render from (M1′ J).
    StreamedInput(NodeId),
    NoTargets,
}

/// Why a finished result wasn't spliced.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecisionReason {
    /// The buffer's audio changed while the job ran.
    BufferChanged,
    /// The buffer was closed while the job ran.
    BufferClosed,
    /// The result's sample rate differs from the buffer's; it can't be spliced.
    SampleRateDiffers { result: u32, buffer: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PendingId(pub u64);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    OpenAsNewBuffer,
    Discard,
}

/// What a render did with one Output node.
#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    Spliced { node: NodeId, buffer: BufferId },
    NewBuffers { node: NodeId, buffers: Vec<BufferId> },
    File { node: NodeId, path: PathBuf },
    /// A set written as one file per item.
    Files { node: NodeId, paths: Vec<PathBuf> },
    FileFailed { node: NodeId, path: PathBuf, message: String },
    /// Kept back; a `NeedsDecision` event asks what to do.
    Pending { node: NodeId, pending: PendingId },
    /// A target without an Output: its result is in the cache under `key`.
    Preview { node: NodeId, key: Option<CacheKey> },
    /// A pitch curve or formant data added under a file in OPEN (`opened`: the file had to be
    /// opened first, M1′ L).
    Data { node: NodeId, item: crate::engine::data::DataId, parent: Option<BufferId>, opened: bool },
}

#[derive(Debug, Clone)]
pub enum EngineEvent {
    JobQueued { job: JobId, label: String, purpose: JobPurpose },
    NodeStarted { job: JobId, node: NodeId },
    NodeProgress { job: JobId, node: NodeId, label: String, fraction: Option<f32> },
    /// Praat has run past its usual time. A warning; the job keeps running until cancelled.
    NodeOverdue { job: JobId, node: NodeId, seconds: u64 },
    NodeDone { job: JobId, node: NodeId, from_cache: bool, side: SideOutputs },
    JobFinished { job: JobId, delivered: Vec<Delivery> },
    JobFailed { job: JobId, node: NodeId, error: Arc<NodeError> },
    JobCancelled { job: JobId },
    /// A queued apply couldn't start when its turn came (the buffer was closed, its selection no
    /// longer suits the process, …).
    JobRefused { job: JobId, error: Arc<ApplyError> },
    NeedsDecision { job: JobId, pending: PendingId, buffer: BufferId, reason: DecisionReason },
    BufferOpened { buffer: BufferId },
    BufferChanged { buffer: BufferId, generation: u64 },
}

// ------------------------------------------------------------------------------- internals

type RunResult = Result<Arc<NodeOutput>, Arc<NodeError>>;

/// What an Input node saw when its render started.
#[derive(Debug, Clone)]
struct InputSnapshot {
    buffer: Option<BufferId>,
    range: (usize, usize),
    generation: u64,
    value: Value,
    /// A pitch-curve or formant input: its row (for where an Output puts its result).
    data: Option<crate::engine::data::DataId>,
    key: CacheKey,
    bits_per_sample: u16,
}

struct Render {
    result_name: String,
    /// Set for an apply that splices into this buffer: applies on one buffer run one at a time.
    apply_buffer: Option<BufferId>,
    graph: Graph,
    purpose: JobPurpose,
    splice: SpliceInfo,
    order: Vec<NodeId>,
    keys: HashMap<NodeId, CacheKey>,
    snapshots: HashMap<NodeId, InputSnapshot>,
    values: HashMap<NodeId, Arc<NodeOutput>>,
    running: HashMap<NodeId, u64>,
    targets: Vec<NodeId>,
    delivered: Vec<Delivery>,
    finished_targets: HashSet<NodeId>,
}

struct Run {
    key: Option<CacheKey>,
    waiters: Vec<(JobId, NodeId)>,
}

struct PendingResult {
    name: String,
    job: JobId,
    value: AudioValue,
    bits_per_sample: u16,
}

#[derive(Default)]
struct Sched {
    next_job: u64,
    next_run: u64,
    next_pending: u64,
    renders: HashMap<JobId, Render>,
    runs: HashMap<u64, Run>,
    by_key: HashMap<CacheKey, u64>,
    pending: HashMap<PendingId, PendingResult>,
    /// Applies that splice into a buffer run one at a time per buffer (decided 2026-12-07): the
    /// next one starts, and takes its snapshot, when the previous one has finished.
    apply_queues: HashMap<BufferId, ApplyQueue>,
}

#[derive(Default)]
struct ApplyQueue {
    active: Option<JobId>,
    waiting: VecDeque<(JobId, ApplyRequest)>,
}

struct Shared {
    buffers: Mutex<BufferStore>,
    /// Pitch curves and formant data under the open files (M1′ L).
    data: Mutex<crate::engine::data::DataStore>,
    catalog: Arc<CdpCatalog>,
    catalog_fingerprint: u128,
    executor: Arc<dyn NodeExecutor>,
    pool: WorkerPool<RunResult>,
    disk: Arc<Mutex<Option<DiskCache>>>,
    memory: Mutex<MemoryLru<Arc<NodeOutput>>>,
    sched: Mutex<Sched>,
    events: Sender<EngineEvent>,
    /// Wakes the engine thread to start the next queued apply on a buffer.
    kick: Sender<BufferId>,
    config: EngineConfig,
}

/// What [`Engine::check`] found.
#[derive(Debug)]
pub struct PatchCheck {
    pub graph: Graph,
    pub problems: Vec<PatchProblem>,
    pub validation: Validation,
    pub ports: HashMap<NodeId, Result<Ports, GraphError>>,
    pub keys: HashMap<NodeId, CacheKey>,
    /// Nodes whose result is in the memory or disk cache.
    pub cached: HashSet<NodeId>,
}

pub struct Engine {
    shared: Arc<Shared>,
    events: Receiver<EngineEvent>,
    stop: Sender<()>,
}

/// A fingerprint of the loaded catalogs (definitions change what a key means).
fn catalog_fingerprint(catalog: &CdpCatalog) -> u128 {
    let mut h = KeyHasher::new();
    for p in &catalog.processes {
        h.str(&format!("{p:?}"));
    }
    h.finish().0
}

impl Engine {
    pub fn new(config: EngineConfig, catalog: Arc<CdpCatalog>, executor: Arc<dyn NodeExecutor>) -> Self {
        let (tx, rx) = unbounded();
        let (stop_tx, stop_rx) = unbounded();
        let (kick_tx, kick_rx) = unbounded();
        let disk = config.cache_root.as_ref().and_then(|root| DiskCache::open(root, config.disk_limit).ok());
        let shared = Arc::new(Shared {
            buffers: Mutex::new(BufferStore::new()),
            data: Mutex::new(crate::engine::data::DataStore::new()),
            catalog_fingerprint: catalog_fingerprint(&catalog),
            catalog,
            executor,
            pool: WorkerPool::new(config.slots),
            disk: Arc::new(Mutex::new(disk)),
            memory: Mutex::new(MemoryLru::new(config.memory_limit)),
            sched: Mutex::new(Sched::default()),
            events: tx,
            kick: kick_tx,
            config,
        });
        let pump = Arc::clone(&shared);
        thread::Builder::new()
            .name("shinui-engine".into())
            .spawn(move || pump_loop(pump, stop_rx, kick_rx))
            .expect("spawn engine thread");
        Self { shared, events: rx, stop: stop_tx }
    }

    pub fn events(&self) -> &Receiver<EngineEvent> {
        &self.events
    }

    /// The open buffers. Hold the guard briefly; the engine takes it to splice results.
    ///
    /// **Never call another engine method while holding it** (`render`, `cancel`,
    /// `apply_process`, `decide`): the engine thread takes its own lock first and then this one,
    /// so holding this while waiting for the other can deadlock.
    pub fn buffers(&self) -> MutexGuard<'_, BufferStore> {
        self.shared.buffers.lock().unwrap()
    }

    /// Pitch curves and formant data. The same rule as `buffers`: hold it briefly, call no
    /// other engine method meanwhile. Never hold both; take `buffers` first if you must.
    pub fn data(&self) -> MutexGuard<'_, crate::engine::data::DataStore> {
        self.shared.data.lock().unwrap()
    }

    pub fn catalog(&self) -> &CdpCatalog {
        &self.shared.catalog
    }

    pub fn set_slots(&self, slots: usize) {
        self.shared.pool.set_slots(slots);
    }

    /// A cached result (memory first, then disk), e.g. to play a preview.
    pub fn result(&self, key: CacheKey) -> Option<Arc<NodeOutput>> {
        if let Some(v) = self.shared.memory.lock().unwrap().get(key) {
            return Some(Arc::clone(v));
        }
        let dir = self.shared.disk.lock().unwrap().as_mut()?.lookup(key)?;
        value::load(&dir).ok().map(Arc::new)
    }

    /// Opens a cached audio result as a new buffer named `name` (a run-only process whose
    /// result is kept: Wave Gesture Path Performer's take, decided 2026-12-13); several sounds
    /// open under their own names (Interactive Vocal Tract Lab). `None` when the result is gone
    /// or is not audio.
    pub fn open_result(&self, key: CacheKey, name: &str) -> Option<Vec<BufferId>> {
        let out = self.result(key)?;
        match &out.value {
            Value::Audio(a) => Some(vec![open_buffer(&self.shared, a, 32, name, &[])]),
            Value::AudioSet(items) => Some(open_set(&self.shared, items, 32, name, &out.side.item_names)),
            _ => None,
        }
    }

    /// Disk cache use (bytes, limit).
    pub fn cache_usage(&self) -> (u64, u64) {
        self.shared.disk.lock().unwrap().as_ref().map_or((0, self.shared.config.disk_limit), DiskCache::usage)
    }

    /// The size of a cached result (disk first, then memory), if it is cached.
    pub fn result_bytes(&self, key: CacheKey) -> Option<u64> {
        if let Some(b) = self.shared.disk.lock().unwrap().as_ref().and_then(|d| d.bytes(key)) {
            return Some(b);
        }
        self.shared.memory.lock().unwrap().bytes(key)
    }

    /// Drops one cached result, so the node renders again ("Re-render this node"). An entry in
    /// use by a running job stays on disk.
    pub fn forget_result(&self, key: CacheKey) {
        self.shared.memory.lock().unwrap().remove(key);
        if let Some(d) = self.shared.disk.lock().unwrap().as_mut() {
            d.forget(key);
        }
    }

    /// Empties the disk and memory caches except entries in use. Returns bytes freed on disk.
    pub fn clear_cache(&self) -> u64 {
        self.shared.memory.lock().unwrap().set_limit(0);
        self.shared.memory.lock().unwrap().set_limit(self.shared.config.memory_limit);
        self.shared.disk.lock().unwrap().as_mut().map_or(0, DiskCache::clear)
    }

    /// Checks a patch from the node window without running anything: what can't be connected,
    /// what's wrong with the graph, each node's ports, and which nodes already have a cached
    /// result. Inputs that are missing are left out rather than failing the check.
    pub fn check(&self, patch: &Patch) -> PatchCheck {
        let sh = &self.shared;
        let (graph, problems) = patch.to_graph(sh.catalog.as_ref());
        let validation = graph.validate(sh.catalog.as_ref());
        let ports = graph.nodes().iter().map(|n| (n.id, n.ports(sh.catalog.as_ref()))).collect();
        let all: HashSet<NodeId> = graph.nodes().iter().map(|n| n.id).collect();
        let keys = snapshot_and_key(sh, &graph, &all, &validation, false).map(|(_, k)| k).unwrap_or_default();
        let cached = {
            let memory = sh.memory.lock().unwrap();
            let disk = sh.disk.lock().unwrap();
            keys.iter()
                .filter(|(_, k)| memory.contains(**k) || disk.as_ref().is_some_and(|d| d.contains(**k)))
                .map(|(id, _)| *id)
                .collect()
        };
        PatchCheck { graph, problems, validation, ports, keys, cached }
    }

    /// Starts a render. Returns its job, or why it can't start.
    pub fn render(&self, req: RenderRequest) -> Result<JobId, RenderError> {
        let job = next_job(&self.shared);
        render_in(&self.shared, job, req, None, false)?;
        Ok(job)
    }

    /// Queues an apply that splices into `buffer` behind any apply already running on it.
    pub(crate) fn queue_apply(&self, buffer: BufferId, req: ApplyRequest) -> Result<JobId, ApplyError> {
        let sh = &self.shared;
        {
            // Refuse now what can be refused now; the real graph is built when its turn comes.
            let store = sh.buffers.lock().unwrap();
            build_apply(sh.catalog.as_ref(), &store, &req)?;
        }
        let job = next_job(sh);
        let mut sched = sh.sched.lock().unwrap();
        let q = sched.apply_queues.entry(buffer).or_default();
        if q.active.is_some() {
            q.waiting.push_back((job, req.clone()));
            drop(sched);
            let _ = sh.events.send(EngineEvent::JobQueued { job, label: req.job_label, purpose: JobPurpose::Apply });
            return Ok(job);
        }
        q.active = Some(job);
        drop(sched);
        if let Err(e) = start_apply(sh, job, buffer, req, false) {
            release_apply(sh, &mut sh.sched.lock().unwrap(), buffer, job);
            return Err(e);
        }
        Ok(job)
    }
}

fn next_job(sh: &Shared) -> JobId {
    let mut sched = sh.sched.lock().unwrap();
    sched.next_job += 1;
    JobId(sched.next_job)
}

/// Builds and starts a queued apply's render against the buffer as it is now.
fn start_apply(sh: &Shared, job: JobId, buffer: BufferId, req: ApplyRequest, announced: bool) -> Result<(), ApplyError> {
    let (graph, targets, splice) = {
        let store = sh.buffers.lock().unwrap();
        build_apply(sh.catalog.as_ref(), &store, &req)?
    };
    let result_name = crate::engine::apply::result_name(sh.catalog.as_ref(), &store_names(sh, &req), &req);
    let request = RenderRequest { graph, targets, purpose: JobPurpose::Apply, label: req.job_label, splice, result_name };
    render_in(sh, job, request, Some(buffer), announced).map_err(ApplyError::Render)
}

fn store_names(sh: &Shared, req: &ApplyRequest) -> String {
    req.buffer.and_then(|b| sh.buffers.lock().unwrap().get(b).map(|b| b.stem())).unwrap_or_default()
}

/// The buffer's running apply has ended: let the next one start.
fn release_apply(sh: &Shared, sched: &mut Sched, buffer: BufferId, job: JobId) {
    if let Some(q) = sched.apply_queues.get_mut(&buffer) {
        if q.active == Some(job) {
            q.active = None;
            if q.waiting.is_empty() {
                sched.apply_queues.remove(&buffer);
            } else {
                let _ = sh.kick.send(buffer);
            }
        }
    }
}

/// Starts the next waiting apply on `buffer` (engine thread, no locks held).
fn start_next_apply(sh: &Shared, buffer: BufferId) {
    loop {
        let (job, req) = {
            let mut sched = sh.sched.lock().unwrap();
            let Some(q) = sched.apply_queues.get_mut(&buffer) else { return };
            if q.active.is_some() {
                return;
            }
            let Some((job, req)) = q.waiting.pop_front() else { return };
            q.active = Some(job);
            (job, req)
        };
        match start_apply(sh, job, buffer, req, true) {
            Ok(()) => return,
            Err(e) => {
                let _ = sh.events.send(EngineEvent::JobRefused { job, error: Arc::new(e) });
                release_apply(sh, &mut sh.sched.lock().unwrap(), buffer, job);
            }
        }
    }
}

/// Snapshots a graph's buffer inputs (within `part`) and keys every node that can be keyed.
/// `strict`: a missing or unassigned input is an error (a render); otherwise that input is left
/// out and what depends on it gets no key (a status check).
fn snapshot_and_key(
    sh: &Shared,
    graph: &Graph,
    part: &HashSet<NodeId>,
    validation: &Validation,
    strict: bool,
) -> Result<(HashMap<NodeId, InputSnapshot>, HashMap<NodeId, CacheKey>), RenderError> {
    // Snapshots of buffer inputs: clone the shared samples under the lock, slice and hash
    // outside it.
    let mut snapshots: HashMap<NodeId, InputSnapshot> = HashMap::new();
    // Markers are part of an input only for a graph with a process that reads them, so moving a
    // marker re-renders nothing else (Peephole Montage, 2026-12-11).
    let wants_markers = graph.nodes().iter().any(|n| match &n.kind {
        NodeKind::Process(p) => crate::engine::graph::ProcessLookup::process(sh.catalog.as_ref(), &p.key).is_some_and(|d| d.praat_marker_input),
        _ => false,
    });
    // The file's name too, only for a process that renames its inputs in Praat (Rhythmic
    // Imprinting, 2026-12-13): renaming a file re-renders nothing else.
    let wants_names = graph.nodes().iter().any(|n| match &n.kind {
        NodeKind::Process(p) => crate::engine::graph::ProcessLookup::process(sh.catalog.as_ref(), &p.key).is_some_and(|d| d.praat_name_inputs),
        _ => false,
    });
    for node in graph.nodes().iter().filter(|n| part.contains(&n.id)) {
        let NodeKind::Input(src) = &node.kind else { continue };
        let buffer_id = match src {
            InputSource::BufferSelection(b) | InputSource::WholeBuffer(b) | InputSource::BufferRange(b, _, _) => *b,
            InputSource::File(_) | InputSource::CurveFile(_) => continue,
            InputSource::Data { id, .. } => {
                let snap = {
                    // Buffers before data, the engine's lock order.
                    let buffers = sh.buffers.lock().unwrap();
                    let store = sh.data.lock().unwrap();
                    store.get(*id).map(|d| data_snapshot(d, &buffers))
                };
                match snap {
                    Some(s) => {
                        snapshots.insert(node.id, s);
                    }
                    None if strict => return Err(RenderError::MissingInput(node.id)),
                    None => {}
                }
                continue;
            }
            InputSource::Unassigned if strict => return Err(RenderError::MissingInput(node.id)),
            InputSource::Unassigned => continue,
        };
        let (channels, rate, marks, range, generation, bits) = {
            let store = sh.buffers.lock().unwrap();
            let Some(buf) = store.get(buffer_id) else {
                if strict {
                    return Err(RenderError::MissingInput(node.id));
                }
                continue;
            };
            let doc = buf.doc();
            if doc.is_streaming() {
                if strict {
                    return Err(RenderError::StreamedInput(node.id));
                }
                continue;
            }
            let len = doc.len_samples();
            let range = match src {
                InputSource::BufferRange(_, s, e) => (*s.min(&len), *e.min(&len)),
                InputSource::BufferSelection(_) => doc.selection.map(|s| s.normalized()).filter(|(s, e)| s < e).unwrap_or((0, len)),
                _ => (0, len),
            };
            let markers: Vec<usize> = if wants_markers { doc.markers.iter().map(|m| m.position).collect() } else { Vec::new() };
            let name = wants_names.then(|| buf.stem()).filter(|n| !n.is_empty());
            (doc.channels.clone(), doc.sample_rate, (doc.head_tail_marks.clone(), markers, name), range, buf.generation(), doc.bits_per_sample)
        };
        let (s, e) = range;
        let sliced: Vec<Vec<f32>> = channels.iter().map(|c| c[s.min(c.len())..e.min(c.len())].to_vec()).collect();
        let (marks, markers, name) = marks;
        let mut key = hash_audio(&channels, range, rate, &marks);
        let markers: Vec<usize> = markers.iter().filter(|&&m| m >= s && m < e).map(|&m| m - s).collect();
        if !markers.is_empty() {
            let mut h = crate::engine::cache::KeyHasher::new();
            h.str("markers").bytes(&key.0.to_le_bytes());
            for &m in &markers {
                h.u64(m as u64);
            }
            key = h.finish();
        }
        if let Some(n) = &name {
            let mut h = crate::engine::cache::KeyHasher::new();
            h.str("name").bytes(&key.0.to_le_bytes()).str(n);
            key = h.finish();
        }
        let value = AudioValue {
            channels: Arc::new(sliced),
            sample_rate: rate,
            head_tail_marks: marks.iter().filter(|&&m| m >= s && m < e).map(|&m| m - s).collect(),
            markers,
            tail_frames: 0,
            name,
        };
        snapshots.insert(node.id, InputSnapshot { buffer: Some(buffer_id), range, generation, value: Value::Audio(value), data: None, key, bits_per_sample: bits });
    }

    let cfg = &sh.config;
    let program = |b: Backend| match b {
        Backend::Cdp => cfg.cdp_identity.clone(),
        Backend::Praat => cfg.praat_identity.clone(),
        _ => String::new(),
    };
    let snaps: Vec<(InputSource, CacheKey)> = graph
        .nodes()
        .iter()
        .filter_map(|n| match (&n.kind, snapshots.get(&n.id)) {
            (NodeKind::Input(src), Some(s)) => Some((src.clone(), s.key)),
            _ => None,
        })
        .collect();
    let input_identity = |src: &InputSource| -> Option<CacheKey> {
        if let InputSource::File(p) | InputSource::CurveFile(p) = src {
            return file_identity(p).map(|id| KeyHasher::new().str("file").str(&id).finish());
        }
        snaps.iter().find(|(s, _)| s == src).map(|(_, k)| *k)
    };
    let file_id = |p: &Path| file_identity(p);
    let ctx = KeyContext {
        catalog_fingerprint: sh.catalog_fingerprint,
        program_identity: &program,
        input_identity: &input_identity,
        file_identity: &file_id,
    };
    let keys = compute_keys(graph, validation, sh.catalog.as_ref(), &ctx);
    Ok((snapshots, keys))
}

/// Starts a render under a job id already given out.
fn render_in(sh: &Shared, job: JobId, req: RenderRequest, apply_buffer: Option<BufferId>, announced: bool) -> Result<(), RenderError> {
    {
        if req.targets.is_empty() {
            return Err(RenderError::NoTargets);
        }
    }
    {
        let validation = req.graph.validate(sh.catalog.as_ref());
        let part = req.graph.upstream(&req.targets);
        let errors: Vec<GraphError> = validation.errors_within(&part).cloned().collect();
        if !errors.is_empty() {
            return Err(RenderError::Invalid(errors));
        }

        let (snapshots, keys) = snapshot_and_key(sh, &req.graph, &part, &validation, true)?;

        let mut sched = sh.sched.lock().unwrap();
        let order: Vec<NodeId> = validation.order.iter().copied().filter(|n| part.contains(n)).collect();
        let mut values = HashMap::new();
        for (id, snap) in &snapshots {
            values.insert(*id, Arc::new(NodeOutput { value: snap.value.clone(), side: SideOutputs::default() }));
        }
        sched.renders.insert(
            job,
            Render {
                result_name: req.result_name,
                apply_buffer,
                graph: req.graph,
                purpose: req.purpose,
                splice: req.splice,
                order,
                keys,
                snapshots,
                values,
                running: HashMap::new(),
                targets: req.targets,
                delivered: Vec::new(),
                finished_targets: HashSet::new(),
            },
        );
        if !announced {
            let _ = sh.events.send(EngineEvent::JobQueued { job, label: req.label, purpose: req.purpose });
        }
        advance(sh, &mut sched, job);
        Ok(())
    }
}

impl Engine {
    /// Cancels a render. Runs another render also waits for keep going.
    pub fn cancel(&self, job: JobId) {
        let sh = &self.shared;
        let mut sched = sh.sched.lock().unwrap();
        if sched.renders.contains_key(&job) {
            drop_render(sh, &mut sched, job);
            let _ = sh.events.send(EngineEvent::JobCancelled { job });
            return;
        }
        // Still waiting its turn behind another apply on the same buffer.
        for q in sched.apply_queues.values_mut() {
            if let Some(i) = q.waiting.iter().position(|(j, _)| *j == job) {
                q.waiting.remove(i);
                let _ = sh.events.send(EngineEvent::JobCancelled { job });
                return;
            }
        }
    }

    /// Answers a `NeedsDecision`.
    pub fn decide(&self, pending: PendingId, decision: Decision) -> Option<BufferId> {
        let sh = &self.shared;
        let p = sh.sched.lock().unwrap().pending.remove(&pending)?;
        match decision {
            Decision::Discard => None,
            Decision::OpenAsNewBuffer => {
                let _ = p.job;
                Some(open_buffer(sh, &p.value, p.bits_per_sample, &p.name, &[]))
            }
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let _ = self.stop.send(());
    }
}

fn file_identity(p: &Path) -> Option<String> {
    let meta = std::fs::metadata(p).ok()?;
    let mtime = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_nanos();
    Some(format!("{}|{}|{}", p.display(), meta.len(), mtime))
}

// ------------------------------------------------------------------------------- the loop

fn pump_loop(sh: Arc<Shared>, stop: Receiver<()>, kick: Receiver<BufferId>) {
    let done = sh.pool.events().clone();
    let progress = sh.pool.progress().clone();
    loop {
        select! {
            recv(stop) -> _ => return,
            recv(kick) -> b => if let Ok(b) = b { start_next_apply(&sh, b) },
            recv(done) -> ev => match ev {
                Ok(PoolEvent::Finished { job, outcome, .. }) => finished(&sh, job.0, outcome),
                Ok(PoolEvent::Started { job, .. }) => for_waiters(&sh, job.0, |j, n| EngineEvent::NodeStarted { job: j, node: n }),
                Ok(_) => {}
                Err(_) => return,
            },
            recv(progress) -> ev => match ev {
                Ok(PoolEvent::Progress { job, label, fraction, .. }) => for_waiters(&sh, job.0, |j, n| EngineEvent::NodeProgress { job: j, node: n, label: label.clone(), fraction }),
                Ok(PoolEvent::Overdue { job, seconds, .. }) => for_waiters(&sh, job.0, |j, n| EngineEvent::NodeOverdue { job: j, node: n, seconds }),
                Ok(_) => {}
                Err(_) => return,
            },
        }
    }
}

fn for_waiters(sh: &Shared, run: u64, make: impl Fn(JobId, NodeId) -> EngineEvent) {
    let sched = sh.sched.lock().unwrap();
    if let Some(r) = sched.runs.get(&run) {
        for &(job, node) in &r.waiters {
            let _ = sh.events.send(make(job, node));
        }
    }
}

/// Starts whatever can start in `job`, and delivers what is ready.
fn advance(sh: &Shared, sched: &mut Sched, job: JobId) {
    let Some(render) = sched.renders.get(&job) else { return };
    let mut to_start: Vec<NodeId> = Vec::new();
    let mut ready_outputs: Vec<NodeId> = Vec::new();
    let mut cached: Vec<(NodeId, Arc<NodeOutput>)> = Vec::new();
    for &id in &render.order {
        if render.values.contains_key(&id) || render.running.contains_key(&id) {
            continue;
        }
        let inputs_ready = render.graph.edges().iter().filter(|e| e.to.node == id).all(|e| render.values.contains_key(&e.from.node));
        if !inputs_ready {
            continue;
        }
        let node = render.graph.node(id).unwrap();
        if matches!(node.kind, NodeKind::Output(_)) {
            if !render.finished_targets.contains(&id) {
                ready_outputs.push(id);
            }
            continue;
        }
        if node.bypass {
            let first = render.graph.edges().iter().filter(|e| e.to.node == id).min_by_key(|e| e.to.port).map(|e| e.from.node);
            if let Some(v) = first.and_then(|f| render.values.get(&f)) {
                cached.push((id, Arc::clone(v)));
            }
            continue;
        }
        if let Some(key) = render.keys.get(&id) {
            if let Some(v) = sh.memory.lock().unwrap().get(*key) {
                cached.push((id, Arc::clone(v)));
                continue;
            }
        }
        to_start.push(id);
    }

    let had_cached = !cached.is_empty();
    if let Some(render) = sched.renders.get_mut(&job) {
        for (id, v) in cached {
            let _ = sh.events.send(EngineEvent::NodeDone { job, node: id, from_cache: true, side: v.side.clone() });
            render.values.insert(id, v);
        }
    }

    for id in to_start {
        start_node(sh, sched, job, id);
    }
    for id in ready_outputs {
        deliver(sh, sched, job, id);
    }
    if had_cached {
        // Newly cached values may unblock more nodes.
        advance(sh, sched, job);
        return;
    }
    finish_if_done(sh, sched, job);
}

fn start_node(sh: &Shared, sched: &mut Sched, job: JobId, id: NodeId) {
    let render = &sched.renders[&job];
    let key = render.keys.get(&id).copied();

    // Somebody is already computing this key: wait for that run.
    if let Some(&run) = key.and_then(|k| sched.by_key.get(&k)) {
        sched.runs.get_mut(&run).unwrap().waiters.push((job, id));
        sched.renders.get_mut(&job).unwrap().running.insert(id, run);
        return;
    }

    sched.next_run += 1;
    let run = sched.next_run;
    let on_disk = key.is_some_and(|k| sh.disk.lock().unwrap().as_ref().is_some_and(|d| d.contains(k)));
    let node = render.graph.node(id).unwrap();
    let inputs: Vec<Value> = {
        // By inlet: an optional inlet with no cable is `Value::Empty`, so later inlets keep
        // their places.
        let edges: Vec<_> = render.graph.edges().iter().filter(|e| e.to.node == id).collect();
        let n = edges.iter().map(|e| usize::from(e.to.port) + 1).max().unwrap_or(0);
        let mut inputs = vec![Value::Empty; n];
        for e in edges {
            inputs[usize::from(e.to.port)] = render.values[&e.from.node].value.clone();
        }
        inputs
    };
    let def = match &node.kind {
        NodeKind::Process(p) => crate::engine::graph::node_def(p, sh.catalog.as_ref()),
        _ => None,
    };
    let task = NodeTask { kind: node.kind.clone(), def, inputs, envelopes: render.graph.envelopes.clone(), purpose: render.purpose, formant_pvoc: render.graph.formant_pvoc(id) };
    // The lane applies even to a disk hit: if loading fails, the task runs the node itself.
    let lane = sh.executor.lane(&task);
    let executor = Arc::clone(&sh.executor);
    let disk = Arc::clone(&sh.disk);

    sched.runs.insert(run, Run { key, waiters: vec![(job, id)] });
    if let Some(k) = key {
        sched.by_key.insert(k, run);
    }
    sched.renders.get_mut(&job).unwrap().running.insert(id, run);

    sh.pool.submit(JobId(run), lane, move |ctx| -> RunResult {
        if on_disk {
            if let Some(out) = key.and_then(|k| load_from_disk(&disk, k)) {
                return Ok(Arc::new(out));
            }
        }
        let out = executor.run(&task, ctx).map_err(Arc::new)?;
        if let Some(k) = key {
            store_on_disk(&disk, k, &out);
        }
        Ok(Arc::new(out))
    });
}

fn load_from_disk(disk: &Mutex<Option<DiskCache>>, key: CacheKey) -> Option<NodeOutput> {
    let dir = {
        let mut d = disk.lock().unwrap();
        let cache = d.as_mut()?;
        let dir = cache.lookup(key)?;
        cache.pin(key);
        dir
    };
    let out = value::load(&dir).ok();
    if let Some(cache) = disk.lock().unwrap().as_mut() {
        cache.unpin(key);
    }
    out
}

fn store_on_disk(disk: &Mutex<Option<DiskCache>>, key: CacheKey, out: &NodeOutput) {
    let staging = match disk.lock().unwrap().as_mut() {
        Some(cache) => cache.stage(key).ok(),
        None => None,
    };
    let Some(staging) = staging else { return };
    if value::save(out, &staging).is_ok() {
        if let Some(cache) = disk.lock().unwrap().as_mut() {
            let _ = cache.commit(key, &staging);
        }
    } else {
        let _ = std::fs::remove_dir_all(&staging);
    }
}

fn finished(sh: &Shared, run: u64, outcome: TaskOutcome<RunResult>) {
    let mut sched = sh.sched.lock().unwrap();
    let Some(r) = sched.runs.remove(&run) else { return };
    if let Some(k) = r.key {
        if sched.by_key.get(&k) == Some(&run) {
            sched.by_key.remove(&k);
        }
    }
    sh.pool.release_job(JobId(run));
    let result: RunResult = match outcome {
        TaskOutcome::Done(r) => r,
        TaskOutcome::Cancelled => Err(Arc::new(NodeError::Cancelled)),
        TaskOutcome::Panicked(m) => Err(Arc::new(NodeError::Panicked(m))),
    };
    if let (Ok(out), Some(k)) = (&result, r.key) {
        sh.memory.lock().unwrap().insert(k, Arc::clone(out), out.bytes());
    }
    let mut touched: Vec<JobId> = Vec::new();
    for (job, node) in r.waiters {
        let Some(render) = sched.renders.get_mut(&job) else { continue };
        render.running.remove(&node);
        match &result {
            Ok(out) => {
                let _ = sh.events.send(EngineEvent::NodeDone { job, node, from_cache: false, side: out.side.clone() });
                render.values.insert(node, Arc::clone(out));
                touched.push(job);
            }
            Err(e) => {
                let _ = sh.events.send(EngineEvent::JobFailed { job, node, error: Arc::clone(e) });
                drop_render(sh, &mut sched, job);
            }
        }
    }
    for job in touched {
        advance(sh, &mut sched, job);
    }
}

/// Removes a render and stops the runs nobody else waits for.
fn drop_render(sh: &Shared, sched: &mut Sched, job: JobId) {
    let Some(render) = sched.renders.remove(&job) else { return };
    if let Some(b) = render.apply_buffer {
        release_apply(sh, sched, b, job);
    }
    for (node, run) in render.running {
        let Some(r) = sched.runs.get_mut(&run) else { continue };
        r.waiters.retain(|w| *w != (job, node));
        if r.waiters.is_empty() {
            sh.pool.cancel(JobId(run));
            // Detach it from its key now: a new render of the same node must start a fresh run,
            // not join one that is winding down.
            if let Some(k) = r.key {
                if sched.by_key.get(&k) == Some(&run) {
                    sched.by_key.remove(&k);
                }
            }
        }
    }
}

fn finish_if_done(sh: &Shared, sched: &mut Sched, job: JobId) {
    let Some(render) = sched.renders.get_mut(&job) else { return };
    // Targets without an Output are previews: done when their value exists.
    let preview_targets: Vec<NodeId> = render
        .targets
        .iter()
        .copied()
        .filter(|t| !render.finished_targets.contains(t))
        .filter(|t| !matches!(render.graph.node(*t).map(|n| &n.kind), Some(NodeKind::Output(_))))
        .filter(|t| render.values.contains_key(t))
        .collect();
    for t in preview_targets {
        let key = render.keys.get(&t).copied();
        render.delivered.push(Delivery::Preview { node: t, key });
        render.finished_targets.insert(t);
    }
    if render.targets.iter().all(|t| render.finished_targets.contains(t)) {
        let render = sched.renders.remove(&job).unwrap();
        if let Some(b) = render.apply_buffer {
            release_apply(sh, sched, b, job);
        }
        let _ = sh.events.send(EngineEvent::JobFinished { job, delivered: render.delivered });
    }
}

// ---------------------------------------------------------------------------- delivery

fn deliver(sh: &Shared, sched: &mut Sched, job: JobId, out_node: NodeId) {
    let render = sched.renders.get_mut(&job).unwrap();
    render.finished_targets.insert(out_node);
    let Some(edge) = render.graph.edges().iter().find(|e| e.to.node == out_node).copied() else { return };
    let value = render.values[&edge.from.node].value.clone();
    let dest = match &render.graph.node(out_node).unwrap().kind {
        NodeKind::Output(d) => d.clone(),
        _ => return,
    };
    // The depth of a file input (a curve or formant input has none).
    let bits = render.snapshots.values().find(|s| s.data.is_none()).map_or(32, |s| s.bits_per_sample);
    let name = render.result_name.clone();
    let item_names = render.values[&edge.from.node].side.item_names.clone();
    // A generator's own marks become markers in the file it opens as.
    let marks = match &render.graph.node(edge.from.node).unwrap().kind {
        NodeKind::Process(p) if crate::engine::graph::ProcessLookup::process(&*sh.catalog, &p.key).is_some_and(|d| d.marks_its_new_file()) => render.values[&edge.from.node].side.marks.clone(),
        _ => Vec::new(),
    };
    // A file kept only when an Apply delivers the result (Corpus Concatenative Codec's Draw
    // contour); best-effort, like the other side files.
    if let (Some(path), Some(bytes)) = (&render.values[&edge.from.node].side.keep_path, &render.values[&edge.from.node].side.sidecar) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, bytes);
    }
    // An Output's `Exactly` length pads or cuts the result (decided 2026-12-21).
    let value = match render.graph.output_lengths.get(&out_node) {
        Some(crate::engine::graph::OutputLength::Exactly(secs)) => match value {
            Value::Audio(a) => Value::Audio(crate::engine::exec::fit_length(&a, *secs)),
            Value::AudioSet(items) => Value::AudioSet(items.iter().map(|a| crate::engine::exec::fit_length(a, *secs)).collect()),
            v => v,
        },
        _ => value,
    };
    let delivery = match (dest, value) {
        (OutputDest::NewBuffer, Value::Audio(a)) => Delivery::NewBuffers { node: out_node, buffers: vec![open_buffer(sh, &a, bits, &name, &marks)] },
        (OutputDest::NewBuffer, Value::AudioSet(items)) => Delivery::NewBuffers {
            node: out_node,
            buffers: open_set(sh, &items, bits, &name, &item_names),
        },
        (OutputDest::File(path), Value::Audio(a)) => match write_file(&path, &a) {
            Ok(()) => Delivery::File { node: out_node, path },
            Err(message) => Delivery::FileFailed { node: out_node, path, message },
        },
        (OutputDest::File(path), Value::AudioSet(items)) => {
            // One file per item: `name_1.wav`, `name_2.wav`, … next to the requested path.
            let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            let mut written = Vec::new();
            let mut failure = None;
            for (i, a) in items.iter().enumerate() {
                let p = path.with_file_name(format!("{stem}_{}.wav", i + 1));
                match write_file(&p, a) {
                    Ok(()) => written.push(p),
                    Err(m) => failure = Some((p, m)),
                }
            }
            match failure {
                None => Delivery::Files { node: out_node, paths: written },
                Some((path, message)) => Delivery::FileFailed { node: out_node, path, message },
            }
        }
        (OutputDest::ReplaceSelection(buffer), Value::Audio(a)) => {
            let snap = splice_snapshot(render, out_node, buffer);
            let label = render.splice.label.clone();
            let tolerance = render.splice.tolerance;
            match splice(sh, buffer, snap.as_ref(), &a, label, tolerance) {
                Ok(()) => Delivery::Spliced { node: out_node, buffer },
                Err(reason) => {
                    sched.next_pending += 1;
                    let pending = PendingId(sched.next_pending);
                    sched.pending.insert(pending, PendingResult { name: name.clone(), job, value: a, bits_per_sample: bits });
                    let _ = sh.events.send(EngineEvent::NeedsDecision { job, pending, buffer, reason });
                    Delivery::Pending { node: out_node, pending }
                }
            }
        }
        (_, v @ (Value::Curve(_) | Value::Formants(_))) => match deliver_data(sh, render, out_node, v, &name) {
            Some(d) => d,
            None => return,
        },
        // Validation refuses every other combination (a set into a selection, spectral data into
        // an Output); nothing to deliver.
        _ => return,
    };
    sched.renders.get_mut(&job).unwrap().delivered.push(delivery);
}

/// The source an Output's curve or formant data belongs to: the first Input up its main chain.
/// A file Input that isn't open is opened (decided 2026-12-10).
fn deliver_data(sh: &Shared, render: &Render, out_node: NodeId, value: Value, name: &str) -> Option<Delivery> {
    use crate::engine::data::DataContent;
    let mut node = out_node;
    let mut source: Option<(Option<BufferId>, f64, bool)> = None;
    for _ in 0..render.graph.nodes().len() {
        let Some(first) = render.graph.edges().iter().filter(|e| e.to.node == node).min_by_key(|e| e.to.port) else { break };
        node = first.from.node;
        if let Some(s) = render.snapshots.get(&node) {
            source = Some(match s.data {
                Some(d) => {
                    let store = sh.data.lock().unwrap();
                    store.get(d).map_or((None, 0.0, false), |d| (d.parent, d.start_secs, false))
                }
                None => {
                    let rate = match &s.value {
                        Value::Audio(a) => a.sample_rate.max(1),
                        _ => 1,
                    };
                    (s.buffer, s.range.0 as f64 / f64::from(rate), false)
                }
            });
            break;
        }
        if let Some(NodeKind::Input(InputSource::File(path))) = render.graph.node(node).map(|n| &n.kind) {
            let opened = {
                let mut buffers = sh.buffers.lock().unwrap();
                let existing = buffers.iter().find(|b| b.doc().path.as_deref() == Some(path.as_path())).map(|b| b.id());
                match existing {
                    Some(id) => Some((id, false)),
                    None => crate::model::io::load_audio(path).ok().map(|doc| (buffers.insert(doc), true)),
                }
            };
            if let Some((id, true)) = opened {
                let _ = sh.events.send(EngineEvent::BufferOpened { buffer: id });
            }
            source = Some(opened.map_or((None, 0.0, false), |(id, o)| (Some(id), 0.0, o)));
            break;
        }
    }
    let (parent, start, opened) = source.unwrap_or((None, 0.0, false));
    // Named after the source (decided 2026-12-10): "voice pitch", "voice formants",
    // "voice @ 0:03.2".
    let stem = parent
        .and_then(|p| sh.buffers.lock().unwrap().get(p).map(|b| b.stem()))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| name.to_string());
    let snapshot_at = {
        let mut n = out_node;
        let mut at = None;
        for _ in 0..render.graph.nodes().len() {
            let Some(first) = render.graph.edges().iter().filter(|e| e.to.node == n).min_by_key(|e| e.to.port) else { break };
            n = first.from.node;
            if let Some(NodeKind::FormantSnapshot { secs }) = render.graph.node(n).map(|x| &x.kind) {
                at = Some(*secs);
                break;
            }
        }
        at
    };
    let name = match &value {
        Value::Curve(_) => crate::engine::data::extracted_name(&stem, "pitch"),
        Value::Formants(f) if f.kind == crate::model::formant::FormantBufferKind::Snapshot => crate::engine::data::snapshot_name(&stem, start + snapshot_at.unwrap_or(0.0)),
        _ => crate::engine::data::extracted_name(&stem, "formants"),
    };
    let name = name.as_str();
    let content = match value {
        Value::Curve(c) => {
            let mut curve = crate::model::curve::PitchCurve::new(name, c.points.as_ref().clone());
            curve.binary_template = c.template.map(|t| t.as_ref().clone());
            // Not edited yet: closing it asks only after an edit.
            curve.dirty = false;
            DataContent::Curve { curve, history: crate::model::curve_history::CurveHistory::new() }
        }
        Value::Formants(f) => DataContent::Formants { kind: f.kind, bytes: f.bytes.as_ref().clone() },
        _ => return None,
    };
    let item = sh.data.lock().unwrap().insert(parent, start, name, content);
    Some(Delivery::Data { node: out_node, item, parent, opened })
}

/// A curve or formant row as a node input.
fn data_snapshot(d: &crate::engine::data::DataItem, buffers: &BufferStore) -> InputSnapshot {
    use crate::engine::data::DataContent;
    let mut h = KeyHasher::new();
    h.str("data");
    let value = match &d.content {
        DataContent::Curve { curve, .. } => {
            h.str("curve").u64(curve.points.len() as u64);
            for &(t, hz) in &curve.points {
                h.f64(t).f64(hz);
            }
            if let Some(t) = &curve.binary_template {
                h.bytes(t);
            }
            // Its length: the parent's, from its start, else up to the last point.
            let len = d
                .parent
                .and_then(|p| buffers.get(p).map(|b| b.doc().len_samples() as f64 / f64::from(b.doc().sample_rate.max(1)) - d.start_secs))
                .filter(|l| *l > 0.0)
                .unwrap_or_else(|| curve.points.last().map_or(0.0, |p| p.0));
            h.f64(len);
            Value::Curve(crate::engine::value::CurveValue {
                points: Arc::new(curve.points.clone()),
                template: curve.binary_template.clone().map(Arc::new),
                len_secs: len,
            })
        }
        DataContent::Formants { kind, bytes } => {
            h.str(&format!("{kind:?}")).bytes(bytes);
            Value::Formants(crate::engine::value::FormantValue { kind: *kind, bytes: Arc::new(bytes.clone()) })
        }
    };
    InputSnapshot { buffer: None, range: (0, 0), generation: d.generation, value, data: Some(d.id), key: h.finish(), bits_per_sample: 32 }
}

fn write_file(path: &Path, a: &AudioValue) -> Result<(), String> {
    let doc = Document { channels: a.channels.as_ref().clone().into(), sample_rate: a.sample_rate, bits_per_sample: 32, ..Document::default() };
    crate::model::io::save_wav(&doc, path).map_err(|e| e.to_string())
}

/// The snapshot a splice replaces: the Input reached by following first inlets up from the
/// Output (the main input, whose range is the selection), if it reads `buffer`. A second input
/// from the same buffer (a whole-buffer side input) never decides the range.
fn splice_snapshot(render: &Render, out_node: NodeId, buffer: BufferId) -> Option<InputSnapshot> {
    let mut node = out_node;
    for _ in 0..render.graph.nodes().len() {
        let first = render.graph.edges().iter().filter(|e| e.to.node == node).min_by_key(|e| e.to.port)?;
        node = first.from.node;
        if let Some(s) = render.snapshots.get(&node) {
            return (s.buffer == Some(buffer)).then(|| s.clone());
        }
    }
    None
}

/// Opens each sound of a set, under its own name when the run named them all.
fn open_set(sh: &Shared, items: &[AudioValue], bits: u16, name: &str, item_names: &[String]) -> Vec<BufferId> {
    items
        .iter()
        .enumerate()
        .map(|(i, a)| {
            let own = match item_names.get(i) {
                Some(n) if item_names.len() == items.len() => n.replace("{name}", name),
                _ if name.contains("{n}") => name.replace("{n}", &(i + 1).to_string()),
                _ => format!("{name} {}", i + 1),
            };
            open_buffer(sh, a, bits, &own, &[])
        })
        .collect()
}

/// `marks`: markers for the new file, in seconds; those past its end are left out.
fn open_buffer(sh: &Shared, a: &AudioValue, bits_per_sample: u16, name: &str, marks: &[(f64, String)]) -> BufferId {
    let markers = marks
        .iter()
        .map(|(secs, label)| crate::model::document::Marker { position: (secs.max(0.0) * f64::from(a.sample_rate)).round() as usize, label: label.clone() })
        .filter(|m| m.position < a.frames())
        .collect();
    let doc = Document {
        channels: a.channels.as_ref().clone().into(),
        sample_rate: a.sample_rate,
        bits_per_sample,
        dirty: true,
        markers,
        ..Document::default()
    };
    let id = {
        let mut store = sh.buffers.lock().unwrap();
        let id = store.insert(doc);
        if let Some(b) = store.get_mut(id) {
            b.set_name(name);
        }
        id
    };
    let _ = sh.events.send(EngineEvent::BufferOpened { buffer: id });
    id
}

/// Splices `a` over the snapshotted range, if the buffer is as it was.
fn splice(sh: &Shared, buffer: BufferId, snap: Option<&InputSnapshot>, a: &AudioValue, label: String, tolerance: usize) -> Result<(), DecisionReason> {
    let mut store = sh.buffers.lock().unwrap();
    let Some(buf) = store.get_mut(buffer) else { return Err(DecisionReason::BufferClosed) };
    let Some(snap) = snap else { return Err(DecisionReason::BufferChanged) };
    if buf.generation() != snap.generation {
        return Err(DecisionReason::BufferChanged);
    }
    if buf.doc().sample_rate != a.sample_rate {
        return Err(DecisionReason::SampleRateDiffers { result: a.sample_rate, buffer: buf.doc().sample_rate });
    }
    let (range, data, tolerance) = ring_tail_over(buf.doc(), snap.range, a, tolerance);
    buf.apply(crate::commands::cdp::cdp_process_command(label, range, data, tolerance));
    let generation = buf.generation();
    drop(store);
    let _ = sh.events.send(EngineEvent::BufferChanged { buffer, generation });
    Ok(())
}

/// tui-wave's Airwindows rule: a tail rings over the audio after the range (mixed with it)
/// instead of pushing it later; only the part with nothing to ring over lengthens the buffer.
/// Returns the range to replace, the data, and the timing tolerance to use.
fn ring_tail_over(doc: &Document, range: (usize, usize), a: &AudioValue, tolerance: usize) -> ((usize, usize), Vec<Vec<f32>>, usize) {
    let mut data = a.channels.as_ref().clone();
    if a.tail_frames == 0 {
        return (range, data, tolerance);
    }
    let (start, end) = range;
    let overlap = a.tail_frames.min(doc.len_samples().saturating_sub(end));
    let extend = a.tail_frames - overlap;
    let input_len = end - start;
    let widest = doc.channel_count().saturating_sub(1);
    for (c, channel) in data.iter_mut().enumerate() {
        let Some(src) = doc.channels.get(c.min(widest)) else { continue };
        for i in 0..overlap {
            if let (Some(dry), Some(out)) = (src.get(end + i), channel.get_mut(input_len + i)) {
                *out += dry;
            }
        }
    }
    ((start, end + overlap), data, extend)
}

#[cfg(test)]
#[path = "scheduler_tests.rs"]
mod tests;
