//! Scheduler tests with a fake executor: deterministic, no external programs.

use super::*;
use crate::engine::apply::{ApplyDest, ApplyRequest};
use crate::engine::exec::NodeTask;
use crate::engine::graph::{NodeFiles, PortRef, ProcessLookup, ProcessNode};
use crate::engine::pool::TaskCtx;
use crate::model::cdp::def::{IoKind, ParamValue};
use crate::model::cdp::envelope_bank::EnvelopeBank;
use crate::model::cdp::pipeline::PvocSettings;
use crossbeam_channel::{bounded, RecvTimeoutError};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// A wav → wav process from the catalog; the fake executor ignores what it really does.
const WAV: &str = "bounce_bounce";
const GENERATOR: &str = "multiosc_multiosc_3";
const GLOB: &str = "distcut_distcut_1";

fn catalog() -> Arc<CdpCatalog> {
    static CAT: OnceLock<Arc<CdpCatalog>> = OnceLock::new();
    Arc::clone(CAT.get_or_init(|| Arc::new(CdpCatalog::load(None).0)))
}

/// Multiplies its input by the first parameter. `-1` fails; a second parameter, if given,
/// becomes the result's sample rate. With a gate, each run waits for one message (or cancel).
#[derive(Default)]
struct Fake {
    runs: AtomicUsize,
    gate: Mutex<Option<Receiver<()>>>,
    /// A file every result carries, to be kept on Apply (`SideOutputs::keep_path`).
    keep: Mutex<Option<PathBuf>>,
    /// How many inputs each run got.
    inputs_seen: Mutex<Vec<usize>>,
}

impl NodeExecutor for Fake {
    fn lane(&self, _: &NodeTask) -> Option<&'static str> {
        None
    }

    fn run(&self, task: &NodeTask, ctx: &TaskCtx) -> Result<NodeOutput, NodeError> {
        self.runs.fetch_add(1, Ordering::SeqCst);
        let gate = self.gate.lock().unwrap().clone();
        if let Some(gate) = gate {
            loop {
                match gate.recv_timeout(Duration::from_millis(5)) {
                    Ok(()) => break,
                    Err(RecvTimeoutError::Timeout) if ctx.cancelled() => return Err(NodeError::Cancelled),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        }
        let NodeKind::Process(p) = &task.kind else { return Err(NodeError::Unsupported("fake runs processes only".into())) };
        let def = task.def.as_ref().unwrap();
        let num = |i: usize| match p.values.get(i) {
            Some(ParamValue::Number(n)) => Some(*n),
            _ => None,
        };
        self.inputs_seen.lock().unwrap().push(task.inputs.len());
        if def.input == IoKind::None || task.inputs.is_empty() {
            return Ok(NodeOutput { value: Value::Audio(AudioValue::new(vec![vec![0.5; 100]], 22_050)), side: SideOutputs::default() });
        }
        let a = task.inputs[0].audio().unwrap();
        let gain = num(0).unwrap_or(1.0);
        if gain == -1.0 {
            return Err(NodeError::Unsupported("boom".into()));
        }
        let mut out = AudioValue::new(a.channels.iter().map(|c| c.iter().map(|s| s * gain as f32).collect()).collect(), a.sample_rate);
        if let Some(rate) = num(1) {
            out.sample_rate = rate as u32;
        }
        let value = if def.output == IoKind::WavGlob { Value::AudioSet(vec![out.clone(), out.clone(), out]) } else { Value::Audio(out) };
        let keep_path = self.keep.lock().unwrap().clone();
        let sidecar = keep_path.as_ref().map(|_| b"contour".to_vec());
        Ok(NodeOutput { value, side: SideOutputs { keep_path, sidecar, ..SideOutputs::default() } })
    }
}

fn engine_with(fake: Arc<Fake>, cache_root: Option<PathBuf>) -> Engine {
    let config = EngineConfig {
        cache_root,
        disk_limit: u64::MAX,
        memory_limit: 1 << 30,
        slots: 4,
        cdp_identity: "cdp".into(),
        praat_identity: "praat".into(),
    };
    Engine::new(config, catalog(), fake)
}

fn open(engine: &Engine, samples: Vec<f32>) -> BufferId {
    let doc = Document { channels: vec![samples].into(), sample_rate: 48_000, ..Document::default() };
    engine.buffers().insert(doc)
}

fn apply(buffer: Option<BufferId>, key: &str, values: Vec<ParamValue>, preview: bool) -> ApplyRequest {
    ApplyRequest {
        buffer,
        key: key.into(),
        values,
        envelopes: EnvelopeBank::default(),
        dest: ApplyDest::Selection,
        extra_inputs: vec![],
        param_inputs: vec![],
        result_name: None,
        variation: None,
        photo: None,
        pvoc: PvocSettings::default(),
        snap_to_zero: false,
        preview,
        job_label: "test".into(),
        undo_label: "Test process".into(),
    }
}

/// Events until `job` ends (finished, failed or cancelled); returns them all.
fn until_done(engine: &Engine, job: JobId) -> Vec<EngineEvent> {
    until_done_within(engine, job, Duration::from_secs(10))
}

/// The same with a wait of its own, for a real-backend run that is slow under a full suite.
fn until_done_within(engine: &Engine, job: JobId, wait: Duration) -> Vec<EngineEvent> {
    let deadline = Instant::now() + wait;
    let mut seen = Vec::new();
    loop {
        let ev = engine.events().recv_timeout(deadline.saturating_duration_since(Instant::now())).expect("job ended in time");
        let end = matches!(&ev,
            EngineEvent::JobFinished { job: j, .. } | EngineEvent::JobFailed { job: j, .. } | EngineEvent::JobCancelled { job: j } if *j == job);
        seen.push(ev);
        if end {
            return seen;
        }
    }
}

fn delivered(events: &[EngineEvent]) -> Vec<Delivery> {
    events.iter().find_map(|e| if let EngineEvent::JobFinished { delivered, .. } = e { Some(delivered.clone()) } else { None }).unwrap_or_default()
}

/// A process that reads the selection only in some modes takes the selection in those and
/// nothing in the others: Kotoński's Selected Sound object (it was refused, "needs 0 inputs")
/// and Corpus Concatenative Codec's Build mode with no file open (2026-12-12).
#[test]
fn a_mode_decides_whether_a_process_reads_the_selection() {
    use crate::model::cdp::ParamKind;
    let fake = Arc::new(Fake::default());
    let engine = engine_with(Arc::clone(&fake), None);
    let cat = catalog();
    let values = |key: &str, set: &[(&str, usize)]| -> Vec<ParamValue> {
        let def = cat.find(key).unwrap();
        def.params
            .iter()
            .map(|p| match set.iter().find(|(n, _)| *n == p.name) {
                Some((_, c)) if matches!(p.kind, ParamKind::Choice { .. }) => ParamValue::Choice(*c),
                _ => p.kind.default_value(),
            })
            .collect()
    };
    let kot = "praat_generative_synthesis_koto_ski_fsm_event_generator";
    let b = open(&engine, vec![0.1; 64]);
    let mut req = apply(Some(b), kot, values(kot, &[("Sound_source", 1)]), true);
    req.dest = ApplyDest::NewBuffer;
    let job = engine.apply_process(req).expect("Selected Sound object takes the selection");
    assert!(matches!(until_done(&engine, job).last(), Some(EngineEvent::JobFinished { .. })));
    let mut req = apply(None, kot, values(kot, &[]), true);
    req.dest = ApplyDest::NewBuffer;
    let job = engine.apply_process(req).expect("the default reads nothing");
    until_done(&engine, job);
    let codec = "praat_py_corpus_concatenative_codec";
    let mut req = apply(None, codec, values(codec, &[("Mode", 1)]), true);
    req.dest = ApplyDest::NewBuffer;
    let job = engine.apply_process(req).expect("Build runs with nothing open");
    until_done(&engine, job);
    assert_eq!(*fake.inputs_seen.lock().unwrap(), vec![1, 0, 0]);
}

/// A result's kept file is written when an Apply delivers it, not by a preview, also when the
/// Apply reuses the preview's cached result (Corpus Concatenative Codec's Draw contour).
#[test]
fn a_kept_file_is_written_on_apply_only() {
    let dir = std::env::temp_dir().join(format!("shinui-keep-{}", std::process::id()));
    let path = dir.join("draw_contours/draw_contour_1.txt");
    let fake = Arc::new(Fake::default());
    *fake.keep.lock().unwrap() = Some(path.clone());
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.1, 0.2, 0.3, 0.4]);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], true)).unwrap();
    until_done(&engine, job);
    assert!(!path.exists(), "a preview keeps nothing");
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    until_done(&engine, job);
    assert_eq!(fake.runs.load(Ordering::SeqCst), 1, "the Apply reused the preview");
    assert_eq!(std::fs::read(&path).unwrap(), b"contour");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn an_apply_splices_into_the_selection_as_one_undo_step() {
    let fake = Arc::new(Fake::default());
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.1, 0.2, 0.3, 0.4]);
    engine.buffers().get_mut(b).unwrap().view_mut().selection = Some(crate::model::selection::Selection { start: 1, end: 3 });
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    let events = until_done(&engine, job);
    assert_eq!(delivered(&events), vec![Delivery::Spliced { node: NodeId(3), buffer: b }]);
    {
        let store = engine.buffers();
        let buf = store.get(b).unwrap();
        assert_eq!(&buf.doc().channels[0][..], &[0.1, 0.4, 0.6, 0.4]);
        assert_eq!(buf.generation(), 1);
        assert_eq!(buf.history().last_label(), Some("Test process"));
    }
    assert!(engine.buffers().get_mut(b).unwrap().undo());
    assert_eq!(&engine.buffers().get(b).unwrap().doc().channels[0][..], &[0.1, 0.2, 0.3, 0.4]);
}

#[test]
fn a_second_identical_render_comes_from_memory_without_running() {
    let fake = Arc::new(Fake::default());
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 64]);
    let first = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(3.0)], true)).unwrap();
    let ev = until_done(&engine, first);
    let Delivery::Preview { key: Some(key), .. } = delivered(&ev)[0] else { panic!("{ev:?}") };
    assert_eq!(engine.result(key).unwrap().value.audio().unwrap().channels[0][0], 1.5);
    let second = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(3.0)], true)).unwrap();
    let ev = until_done(&engine, second);
    assert!(ev.iter().any(|e| matches!(e, EngineEvent::NodeDone { from_cache: true, .. })));
    assert_eq!(fake.runs.load(Ordering::SeqCst), 1);
}

/// A cached result opens as a new, named buffer (a run-only take, 2026-12-13); a missing key
/// opens nothing.
#[test]
fn a_cached_result_opens_as_a_named_buffer() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 64]);
    let ev = until_done(&engine, engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(3.0)], true)).unwrap());
    let Delivery::Preview { key: Some(key), .. } = delivered(&ev)[0] else { panic!("{ev:?}") };
    let opened = engine.open_result(key, "Take").expect("opens");
    let store = engine.buffers();
    let buf = store.get(opened[0]).unwrap();
    assert_eq!(buf.display_name(), "Take");
    assert_eq!(buf.doc().channels[0][0], 1.5);
    drop(store);
    assert!(engine.open_result(crate::engine::cache::CacheKey(0xdead), "x").is_none());
}

#[test]
fn the_disk_cache_serves_a_new_engine_on_the_same_folder() {
    let root = std::env::temp_dir().join(format!("shinui-sched-disk-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let fake = Arc::new(Fake::default());
    {
        let engine = engine_with(Arc::clone(&fake), Some(root.clone()));
        let b = open(&engine, vec![0.25; 64]);
        let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], true)).unwrap();
        until_done(&engine, job);
    }
    let fake2 = Arc::new(Fake::default());
    let engine = engine_with(Arc::clone(&fake2), Some(root.clone()));
    let b = open(&engine, vec![0.25; 64]); // same audio, new buffer, new session
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], true)).unwrap();
    let ev = until_done(&engine, job);
    let Delivery::Preview { key: Some(key), .. } = delivered(&ev)[0] else { panic!() };
    assert_eq!(fake2.runs.load(Ordering::SeqCst), 0, "loaded from disk, not run");
    assert_eq!(engine.result(key).unwrap().value.audio().unwrap().channels[0][0], 0.5);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn renders_share_a_run_and_cancelling_one_keeps_it_for_the_other() {
    let fake = Arc::new(Fake::default());
    let (open_gate, gate) = bounded::<()>(8);
    *fake.gate.lock().unwrap() = Some(gate);
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 64]);
    let a = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(4.0)], true)).unwrap();
    let c = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(4.0)], true)).unwrap();
    engine.cancel(a);
    open_gate.send(()).unwrap();
    let ev_c = until_done(&engine, c);
    assert!(matches!(delivered(&ev_c)[0], Delivery::Preview { .. }));
    assert_eq!(fake.runs.load(Ordering::SeqCst), 1, "one run for both renders");
}

#[test]
fn cancelling_the_only_render_stops_its_run() {
    let fake = Arc::new(Fake::default());
    let (_keep_closed, gate) = bounded::<()>(1);
    *fake.gate.lock().unwrap() = Some(gate);
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 64]);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(5.0)], true)).unwrap();
    while fake.runs.load(Ordering::SeqCst) == 0 {
        thread::sleep(Duration::from_millis(2));
    }
    engine.cancel(job);
    let ev = until_done(&engine, job);
    assert!(matches!(ev.last(), Some(EngineEvent::JobCancelled { .. })));
    // The run saw its flag: a new render of the same thing starts a fresh run.
    *fake.gate.lock().unwrap() = None;
    let again = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(5.0)], true)).unwrap();
    until_done(&engine, again);
    assert_eq!(fake.runs.load(Ordering::SeqCst), 2);
}

#[test]
fn an_edit_while_running_asks_instead_of_splicing() {
    let fake = Arc::new(Fake::default());
    let (open_gate, gate) = bounded::<()>(1);
    *fake.gate.lock().unwrap() = Some(gate);
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 8]);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    engine.buffers().get_mut(b).unwrap().edit_samples(|d, _| d.channels[0][0] = 0.0); // the user edits meanwhile
    open_gate.send(()).unwrap();
    let ev = until_done(&engine, job);
    let pending = ev
        .iter()
        .find_map(|e| match e {
            EngineEvent::NeedsDecision { pending, reason: DecisionReason::BufferChanged, buffer, .. } if *buffer == b => Some(*pending),
            _ => None,
        })
        .expect("asked");
    assert_eq!(engine.buffers().get(b).unwrap().doc().channels[0][1], 0.5, "not spliced into shifted audio");
    let new = engine.decide(pending, Decision::OpenAsNewBuffer).unwrap();
    assert_eq!(&engine.buffers().get(new).unwrap().doc().channels[0][..], &[1.0; 8]);
    assert!(engine.decide(pending, Decision::Discard).is_none(), "answered once");
}

#[test]
fn a_result_at_another_sample_rate_is_offered_as_a_new_buffer() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 8]);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(1.0), ParamValue::Number(44_100.0)], false)).unwrap();
    let ev = until_done(&engine, job);
    assert!(ev.iter().any(|e| matches!(e, EngineEvent::NeedsDecision { reason: DecisionReason::SampleRateDiffers { result: 44_100, buffer: 48_000 }, .. })));
}

#[test]
fn a_failing_node_fails_the_job_and_names_the_node() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 8]);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(-1.0)], false)).unwrap();
    let ev = until_done(&engine, job);
    assert!(matches!(ev.last(), Some(EngineEvent::JobFailed { node: NodeId(2), .. })), "{ev:?}");
    assert_eq!(engine.buffers().get(b).unwrap().generation(), 0);
}

#[test]
fn generators_and_glob_outputs_open_new_buffers() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let job = engine.apply_process(apply(None, GENERATOR, vec![], false)).unwrap();
    let ev = until_done(&engine, job);
    let Delivery::NewBuffers { buffers, .. } = &delivered(&ev)[0] else { panic!("{ev:?}") };
    assert_eq!(engine.buffers().get(buffers[0]).unwrap().doc().sample_rate, 22_050);
    let generator_title = catalog().process(GENERATOR).unwrap().title.clone();
    assert_eq!(engine.buffers().get(buffers[0]).unwrap().display_name(), generator_title, "a generator's result is named after the process");

    let b = open(&engine, vec![0.5; 8]);
    engine.buffers().get_mut(b).unwrap().set_name("take");
    let job = engine.apply_process(apply(Some(b), GLOB, vec![ParamValue::Number(1.0)], false)).unwrap();
    let ev = until_done(&engine, job);
    let Delivery::NewBuffers { buffers, .. } = &delivered(&ev)[0] else { panic!("{ev:?}") };
    assert_eq!(buffers.len(), 3, "one buffer per result");
    let glob_title = catalog().process(GLOB).unwrap().title.clone();
    assert_eq!(engine.buffers().get(buffers[1]).unwrap().display_name(), format!("take \u{2013} {glob_title} 2"), "<source> – <process>, numbered");
    assert_eq!(engine.buffers().get(b).unwrap().generation(), 0, "the source is untouched");
}

#[test]
fn a_graph_with_an_unrelated_broken_branch_still_renders() {
    let cat = catalog();
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 8]);
    let mut g = Graph::new();
    let i = g.add(NodeKind::Input(InputSource::WholeBuffer(b)));
    let p = g.add(NodeKind::Process(ProcessNode { key: WAV.into(), values: vec![ParamValue::Number(2.0)], seed: None, inlets: None, files: NodeFiles::default() }));
    let o = g.add(NodeKind::Output(OutputDest::NewBuffer));
    g.connect(PortRef { node: i, port: 0 }, PortRef { node: p, port: 0 }, cat.as_ref()).unwrap();
    g.connect(PortRef { node: p, port: 0 }, PortRef { node: o, port: 0 }, cat.as_ref()).unwrap();
    g.add(NodeKind::Process(ProcessNode { key: WAV.into(), values: vec![], seed: None, inlets: None, files: NodeFiles::default() })); // unconnected
    let job = engine
        .render(RenderRequest { graph: g, targets: vec![o], purpose: JobPurpose::Apply, label: String::new(), splice: SpliceInfo { label: String::new(), tolerance: 0 }, result_name: "result".into() })
        .unwrap();
    assert!(matches!(delivered(&until_done(&engine, job))[0], Delivery::NewBuffers { .. }));
}

#[test]
fn a_reverb_tail_rings_over_what_follows_and_only_the_rest_lengthens_the_buffer() {
    let doc = Document { channels: vec![vec![1.0, 1.0, 1.0, 1.0, 1.0, 1.0]].into(), sample_rate: 48_000, ..Document::default() };
    // Range 2..4 processed; result = 2 processed frames + 3 tail frames; 2 frames follow it.
    let mut a = AudioValue::new(vec![vec![0.5, 0.5, 0.1, 0.1, 0.1]], 48_000);
    a.tail_frames = 3;
    let (range, data, tolerance) = ring_tail_over(&doc, (2, 4), &a, 0);
    assert_eq!(range, (2, 6), "the splice reaches over the two frames that follow");
    assert_eq!(data[0], vec![0.5, 0.5, 1.1, 1.1, 0.1], "tail mixed with the dry audio it rings over");
    assert_eq!(tolerance, 1, "only the frame with nothing to ring over lengthens the buffer");
}

// ------------------------------------------------------------ real backends (smoke tests)
//
// Through the whole engine with the real executor. They run where the programs are (CDP in
// `./cdp`, Praat on PATH with the praatAudioTools submodule checked out), like the runner's own
// tests, and skip elsewhere.

fn real_engine() -> Option<Engine> {
    let root = std::path::Path::new(crate::REPO_ROOT);
    let cdp_dir = std::env::var("SHINUI_CDP_DIR").map(PathBuf::from).unwrap_or_else(|_| root.join("cdp"));
    let exec = crate::engine::exec::RealExecutor {
        config: crate::engine::exec::ExecConfig {
            cdp_dir,
            praat_bin: "praat".into(),
            audiotools_dir: root.join("third_party/praat-audiotools"),
            praat_state_dir: crate::praat::runner::state_dir(),
        },
    };
    let config = EngineConfig { cache_root: None, disk_limit: 0, memory_limit: 1 << 30, slots: 4, cdp_identity: "cdp".into(), praat_identity: "praat".into() };
    Some(Engine::new(config, catalog(), Arc::new(exec)))
}

fn stereo_tone(engine: &Engine, seconds: f32) -> BufferId {
    let n = (48_000.0 * seconds) as usize;
    let ch = |hz: f32| (0..n).map(|i| 0.3 * (2.0 * std::f32::consts::PI * hz * i as f32 / 48_000.0).sin()).collect::<Vec<f32>>();
    let doc = Document { channels: vec![ch(220.0), ch(330.0)].into(), sample_rate: 48_000, ..Document::default() };
    engine.buffers().insert(doc)
}

fn defaults(key: &str) -> Vec<ParamValue> {
    catalog().process(key).unwrap().params.iter().map(|p| p.default_value()).collect()
}

#[test]
fn smoke_cdp_spectral_apply_splices_through_analyse_and_resynthesise() {
    if crate::cdp::validate_cdp_dir(&std::path::Path::new(crate::REPO_ROOT).join("cdp")).is_err() && std::env::var("SHINUI_CDP_DIR").is_err() {
        eprintln!("skipping: no real CDP install found");
        return;
    }
    let engine = real_engine().unwrap();
    let b = stereo_tone(&engine, 1.0);
    let job = engine.apply_process(apply(Some(b), "blur_avrg", defaults("blur_avrg"), false)).unwrap();
    let ev = until_done(&engine, job);
    assert!(matches!(delivered(&ev).first(), Some(Delivery::Spliced { .. })), "{ev:?}");
    let store = engine.buffers();
    let doc = store.get(b).unwrap().doc();
    assert_eq!(doc.channel_count(), 2);
    assert!(doc.channels[0].iter().any(|s| s.abs() > 1e-3));
}

/// The user's patch of 2026-12-17: a stereo file analysed at FFT size 512, a Formant Snapshot
/// of it into Oneform Put's snapshot inlet. The snapshot used to be made at 1024 and CDP refused
/// the pair ("oneform put (R): INVALID DATA"); it now follows the Analyse node.
#[test]
fn smoke_a_formant_snapshot_follows_the_analysis_it_is_imposed_on() {
    use crate::engine::patch::Patch;
    if crate::cdp::validate_cdp_dir(&std::path::Path::new(crate::REPO_ROOT).join("cdp")).is_err() && std::env::var("SHINUI_CDP_DIR").is_err() {
        eprintln!("skipping: no real CDP install found");
        return;
    }
    let engine = real_engine().unwrap();
    let b = stereo_tone(&engine, 1.0);
    let values = serde_json::to_string(&defaults("oneform_put_1")).unwrap();
    let json = format!(
        r#"{{"nodes": [
            {{"id": 1, "kind": {{"type": "input", "source": {{"type": "whole", "buffer": {b}}}}}, "pos": [0, 0]}},
            {{"id": 2, "kind": {{"type": "analyse", "points": 512, "overlap": 3}}, "pos": [0, 0]}},
            {{"id": 3, "kind": {{"type": "formant_snapshot", "secs": 0.03}}, "pos": [0, 0]}},
            {{"id": 4, "kind": {{"type": "process", "key": "oneform_put_1", "values": {values}}}, "pos": [0, 0]}},
            {{"id": 5, "kind": {{"type": "resynthesise"}}, "pos": [0, 0]}},
            {{"id": 6, "kind": {{"type": "output", "dest": {{"type": "new_buffer"}}}}, "pos": [0, 0]}}
        ],
        "edges": [{{"from": 1, "to": 2}}, {{"from": 1, "to": 3}}, {{"from": 2, "to": 4}},
                  {{"from": 3, "to": 4, "inlet": 1}}, {{"from": 4, "to": 5}}, {{"from": 5, "to": 6}}]}}"#,
        b = b.0
    );
    let patch: Patch = serde_json::from_str(&json).unwrap();
    let check = engine.check(&patch);
    assert!(check.problems.is_empty(), "{:?}", check.problems);
    let job = engine
        .render(RenderRequest {
            graph: check.graph,
            targets: vec![NodeId(6)],
            purpose: JobPurpose::Apply,
            label: String::new(),
            splice: SpliceInfo { label: String::new(), tolerance: 0 },
            result_name: "patch".into(),
        })
        .unwrap();
    let ev = until_done(&engine, job);
    assert!(matches!(delivered(&ev).first(), Some(Delivery::NewBuffers { .. })), "{ev:?}");
}

#[test]
fn smoke_airwindows_reverb_rings_its_tail_into_the_buffer() {
    let engine = real_engine().unwrap();
    let key = catalog().processes.iter().find(|p| p.title == "Galactic").unwrap().key.clone();
    let b = stereo_tone(&engine, 0.5);
    let before = engine.buffers().get(b).unwrap().doc().len_samples();
    let job = engine.apply_process(apply(Some(b), &key, defaults(&key), false)).unwrap();
    let ev = until_done(&engine, job);
    assert!(matches!(delivered(&ev).first(), Some(Delivery::Spliced { .. })), "{ev:?}");
    assert!(engine.buffers().get(b).unwrap().doc().len_samples() > before, "a whole-buffer apply has nothing to ring over, so the tail lengthens it");
}

#[test]
fn smoke_praat_process_runs_through_the_engine() {
    let root = std::path::Path::new(crate::REPO_ROOT);
    if crate::praat::probe_praat("praat").is_err() || crate::praat::validate_audiotools_dir(&root.join("third_party/praat-audiotools")).is_err() {
        eprintln!("skipping: Praat or praatAudioTools not available");
        return;
    }
    let engine = real_engine().unwrap();
    let key = "praat_filter_color_frequency_shifter";
    let b = stereo_tone(&engine, 1.0);
    let job = engine.apply_process(apply(Some(b), key, defaults(key), true)).unwrap();
    let ev = until_done(&engine, job);
    let Some(Delivery::Preview { key: Some(k), .. }) = delivered(&ev).first().cloned() else { panic!("{ev:?}") };
    let out = engine.result(k).unwrap();
    let audio = out.value.audio().unwrap();
    assert!(audio.has_audio());
    assert!(audio.channels.iter().flatten().any(|s| s.abs() > 1e-3));
}

/// Rhythmic Imprinting through the engine (2026-12-13): Existing Sound A needs the Second input;
/// with it, the inputs reach Praat under their file names, and Compare all three opens three
/// files under the script's names, Hybrid first.
#[test]
fn smoke_rhythmic_imprinting_compare_opens_three_named_files() {
    let root = std::path::Path::new(crate::REPO_ROOT);
    if crate::praat::probe_praat("praat").is_err() || crate::praat::validate_audiotools_dir(&root.join("third_party/praat-audiotools")).is_err() {
        eprintln!("skipping: Praat or praatAudioTools not available");
        return;
    }
    let real_state = crate::praat::runner::state_dir();
    if crate::praat::runner::python_venv_bin(&real_state).is_none() {
        eprintln!("skipping: no shinui Python venv");
        return;
    }
    // A state folder of its own (the engine's cache lands there), with the real venv linked in.
    let state = std::env::temp_dir().join(format!("shinui-ri-engine-{}", std::process::id()));
    std::fs::create_dir_all(&state).unwrap();
    std::os::unix::fs::symlink(real_state.join("pyenv"), state.join("pyenv")).ok();
    let exec = crate::engine::exec::RealExecutor {
        config: crate::engine::exec::ExecConfig {
            cdp_dir: root.join("cdp"),
            praat_bin: "praat".into(),
            audiotools_dir: root.join("third_party/praat-audiotools"),
            praat_state_dir: state.clone(),
        },
    };
    let config = EngineConfig { cache_root: None, disk_limit: 0, memory_limit: 1 << 30, slots: 4, cdp_identity: "cdp".into(), praat_identity: "praat".into() };
    let engine = Engine::new(config, catalog(), Arc::new(exec));
    let key = "praat_py_rhythmic_imprinting";
    let def = catalog().process(key).unwrap().clone();
    let idx = |n: &str| def.params.iter().position(|p| p.name == n).unwrap();
    let mut seed = 7u32;
    let bursts: Vec<f32> = (0..44_100 * 4)
        .map(|i| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            if i % 17_640 < 6_615 { ((seed >> 9) as f32 / 8_388_608.0 - 1.0) * 0.5 } else { 0.0 }
        })
        .collect();
    let tones: Vec<f32> = (0..44_100 * 4).map(|i| (i as f32 * if (i / 11_025) % 4 < 2 { 0.05 } else { 0.08 }).sin() * 0.4 * ((i / 5_512) % 2) as f32).collect();
    let a = engine.buffers().insert(Document { channels: vec![bursts].into(), sample_rate: 44_100, ..Document::default() });
    engine.buffers().get_mut(a).unwrap().set_name("drums");
    let b = engine.buffers().insert(Document { channels: vec![tones].into(), sample_rate: 44_100, ..Document::default() });
    engine.buffers().get_mut(b).unwrap().set_name("take");
    let mut values = defaults(key);
    values[idx("Internal Preset")] = ParamValue::Choice(0);
    values[idx("Matching_method")] = ParamValue::Choice(3);
    values[idx("Training")] = ParamValue::Choice(1);

    // Existing Sound A without the Second input: an input-count error.
    assert!(matches!(
        engine.apply_process(apply(Some(a), key, values.clone(), false)),
        Err(crate::engine::apply::ApplyError::InputCount { min: 2, max: Some(2), got: 1 })
    ));
    let mut req = apply(Some(a), key, values.clone(), false);
    req.extra_inputs = vec![InputSource::WholeBuffer(b)];
    // About 5 s alone; much longer beside the rest of the suite.
    let ev = until_done_within(&engine, engine.apply_process(req).unwrap(), Duration::from_secs(180));
    let Delivery::NewBuffers { buffers, .. } = &delivered(&ev)[0] else { panic!("{ev:?}") };
    let names: Vec<String> = buffers.iter().map(|&x| engine.buffers().get(x).unwrap().display_name()).collect();
    assert_eq!(names.len(), 3, "{names:?}");
    assert!(names[0].starts_with("take_by_drums_RI_hybrid"), "{names:?}");
    assert!(names[1].starts_with("take_by_drums_RI_acoustic"), "{names:?}");
    assert!(names[2].starts_with("take_by_drums_RI_cnn"), "{names:?}");
    std::fs::remove_dir_all(&state).ok();
}

// ------------------------------------------------------------ review follow-ups

#[test]
fn an_apply_after_a_preview_with_the_same_values_does_not_run_again() {
    let fake = Arc::new(Fake::default());
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 16]);
    let preview = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], true)).unwrap();
    until_done(&engine, preview);
    let job = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    let ev = until_done(&engine, job);
    assert!(matches!(delivered(&ev)[0], Delivery::Spliced { .. }));
    assert_eq!(fake.runs.load(Ordering::SeqCst), 1, "Apply reused the preview");
}

#[test]
fn a_second_input_from_the_same_buffer_does_not_change_the_splice_range() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
    let mut req = apply(Some(b), "distort_interact_1", vec![ParamValue::Number(2.0)], false);
    req.extra_inputs = vec![InputSource::WholeBuffer(b)];
    for _ in 0..5 {
        // Undo moves the selection, so set it every time.
        engine.buffers().get_mut(b).unwrap().view_mut().selection = Some(crate::model::selection::Selection { start: 2, end: 4 });
        // Repeat: the old code picked a snapshot from a HashMap, so a wrong pick was random.
        let job = engine.apply_process(req.clone()).unwrap();
        assert!(matches!(delivered(&until_done(&engine, job))[0], Delivery::Spliced { .. }));
        let store = engine.buffers();
        let doc = store.get(b).unwrap().doc();
        assert_eq!(doc.len_samples(), 6, "the selection was replaced, not the whole buffer");
        assert_eq!((doc.channels[0][0], doc.channels[0][5]), (0.1, 0.6), "outside the selection untouched");
        drop(store);
        engine.buffers().get_mut(b).unwrap().undo();
    }
}

#[test]
fn wrong_input_counts_and_widths_are_errors_not_panics() {
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 8]);
    let mut too_many = apply(Some(b), WAV, vec![ParamValue::Number(1.0)], false);
    too_many.extra_inputs = vec![InputSource::WholeBuffer(b)];
    assert!(matches!(engine.apply_process(too_many), Err(crate::engine::apply::ApplyError::InputCount { min: 1, max: Some(1), got: 2 })));
    let short = apply(Some(b), "distort_interact_1", vec![], false); // needs a second input
    assert!(matches!(engine.apply_process(short), Err(crate::engine::apply::ApplyError::InputCount { min: 2, got: 1, .. })));

    let six = engine.buffers().insert(Document { channels: vec![vec![0.5f32; 8]; 6].into(), sample_rate: 48_000, ..Document::default() });
    let aw = catalog().processes.iter().find(|p| p.title == "Galactic").unwrap().key.clone();
    assert!(matches!(engine.apply_process(apply(Some(six), &aw, vec![], false)), Err(crate::engine::apply::ApplyError::Channels(_))));

    assert!(matches!(engine.apply_process(apply(Some(b), crate::model::cdp::native::MIXER_KEY, vec![], false)), Err(crate::engine::apply::ApplyError::NeedsGraph)));
    let photo = catalog().processes.iter().find(|p| p.input == IoKind::Photo).unwrap().key.clone();
    assert!(matches!(engine.apply_process(apply(None, &photo, vec![], false)), Err(crate::engine::apply::ApplyError::MissingPhoto)));
}

#[test]
fn applies_on_one_buffer_queue_and_the_second_works_on_the_first_ones_result() {
    let fake = Arc::new(Fake::default());
    let (open_gate, gate) = bounded::<()>(8);
    *fake.gate.lock().unwrap() = Some(gate);
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 8]);
    let first = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    let second = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(3.0)], false)).unwrap();
    let third = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(10.0)], false)).unwrap();
    engine.cancel(third); // cancelled while waiting its turn
    while fake.runs.load(Ordering::SeqCst) == 0 {
        thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(fake.runs.load(Ordering::SeqCst), 1, "the second waits for the first");
    open_gate.send(()).unwrap();
    open_gate.send(()).unwrap();
    let ev = until_done(&engine, second);
    assert!(!ev.iter().any(|e| matches!(e, EngineEvent::NeedsDecision { .. })), "no prompt: it ran on the first one's result");
    assert!(ev.iter().any(|e| matches!(e, EngineEvent::JobFinished { job, .. } if *job == first)));
    assert!(ev.iter().any(|e| matches!(e, EngineEvent::JobCancelled { job } if *job == third)));
    assert_eq!(&engine.buffers().get(b).unwrap().doc().channels[0][..], &[3.0; 8], "0.5 × 2 × 3");
    assert_eq!(fake.runs.load(Ordering::SeqCst), 2);
}

#[test]
fn previews_are_not_queued_behind_an_apply() {
    let fake = Arc::new(Fake::default());
    let (open_gate, gate) = bounded::<()>(8);
    *fake.gate.lock().unwrap() = Some(gate);
    let engine = engine_with(Arc::clone(&fake), None);
    let b = open(&engine, vec![0.5; 8]);
    let _apply = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(2.0)], false)).unwrap();
    let _preview = engine.apply_process(apply(Some(b), WAV, vec![ParamValue::Number(7.0)], true)).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while fake.runs.load(Ordering::SeqCst) < 2 && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(fake.runs.load(Ordering::SeqCst), 2, "the preview runs alongside the apply");
    open_gate.send(()).unwrap();
    open_gate.send(()).unwrap();
}

#[test]
fn a_patch_from_the_node_window_checks_renders_and_then_shows_as_cached() {
    use crate::engine::patch::Patch;
    let engine = engine_with(Arc::new(Fake::default()), None);
    let b = open(&engine, vec![0.5; 8]);
    let json = format!(
        r#"{{"nodes": [
            {{"id": 5, "kind": {{"type": "input", "source": {{"type": "whole", "buffer": {}}}}}, "pos": [0, 0]}},
            {{"id": 9, "kind": {{"type": "process", "key": "{WAV}", "values": [{{"Number": 2.0}}]}}, "pos": [120, 0]}},
            {{"id": 2, "kind": {{"type": "output", "dest": {{"type": "new_buffer"}}}}, "pos": [240, 0]}},
            {{"id": 3, "kind": {{"type": "process", "key": "{WAV}", "values": []}}}}
        ],
        "edges": [{{"from": 5, "to": 9}}, {{"from": 9, "to": 2}}]}}"#,
        b.0
    );
    let patch: Patch = serde_json::from_str(&json).unwrap();

    let check = engine.check(&patch);
    assert!(check.problems.is_empty());
    assert!(check.keys.contains_key(&NodeId(9)));
    assert!(!check.keys.contains_key(&NodeId(3)), "an unconnected node has no input, so no key");
    assert!(check.cached.is_empty());

    // Listening at node 9 renders its part only and hands back its key.
    let job = engine
        .render(RenderRequest {
            graph: check.graph.clone(),
            targets: vec![NodeId(9)],
            purpose: JobPurpose::Preview,
            label: String::new(),
            splice: SpliceInfo { label: String::new(), tolerance: 0 },
            result_name: "patch".into(),
        })
        .unwrap();
    let got = delivered(&until_done(&engine, job));
    let Delivery::Preview { node, key: Some(key) } = got[0] else { panic!("{got:?}") };
    assert_eq!((node, key), (NodeId(9), check.keys[&NodeId(9)]));
    let Value::Audio(a) = &engine.result(key).unwrap().value else { panic!() };
    assert_eq!(a.channels[0][0], 1.0);
    assert!(engine.check(&patch).cached.contains(&NodeId(9)));

    // Rendering the Output opens a new buffer.
    let job = engine
        .render(RenderRequest {
            graph: check.graph,
            targets: vec![NodeId(2)],
            purpose: JobPurpose::Apply,
            label: String::new(),
            splice: SpliceInfo { label: String::new(), tolerance: 0 },
            result_name: "patch".into(),
        })
        .unwrap();
    assert!(matches!(delivered(&until_done(&engine, job))[0], Delivery::NewBuffers { .. }));
}
