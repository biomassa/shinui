//! The Tauri side of shinui: commands the webview calls, over the `shinui-core` engine.
//!
//! The engine owns the open buffers (samples, undo, waveform pyramid). This layer adds what only
//! the GUI needs: a playback engine per buffer, and the translation of engine events into
//! webview events.
//!
//! Sample data never travels as JSON. The waveform commands answer with raw little-endian `f32`
//! bytes (`tauri::ipc::Response`), which the frontend reads as an `ArrayBuffer`, and they only
//! ever return one value pair per screen column, so the cost is bounded by the window width, not
//! by the file length.
//!
//! **Lock rule** (see `Engine::buffers`): never call an engine method while holding the buffer
//! guard.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use shinui_core::audio::engine::AudioEngine;
use shinui_core::config::Config;
use shinui_core::engine::cache::DEFAULT_MEMORY_LIMIT;
use shinui_core::engine::exec::{program_identities, ExecConfig, RealExecutor};
use shinui_core::engine::pool::default_slots;
use shinui_core::engine::apply::{forces_new_buffer, ApplyDest, ApplyRequest};
use shinui_core::engine::cache::CacheKey;
use shinui_core::engine::graph::{InputSource, ProcessLookup};
use shinui_core::engine::messages::{describe, describe_apply};
use shinui_core::engine::pool::JobId;
use shinui_core::engine::scheduler::{Decision, DecisionReason, Delivery, PendingId};
use shinui_core::engine::{Buffer, BufferId, Engine, EngineConfig, EngineEvent};
use shinui_core::model::cdp::def::{Backend, IoKind, ParamValue, ProcessDef};
use shinui_core::model::cdp::envelope_bank::EnvelopeBank;
use shinui_core::model::cdp::pipeline::PvocSettings;
use shinui_core::model::cdp::CdpCatalog;
use shinui_core::model::history::History;
use shinui_core::model::selection::Selection;
use tauri::ipc::Response;
use tauri::Emitter;
use tauri::Manager;

mod data;
mod patch;
mod recording;
mod theme;
mod update;

struct AppState {
    engine: Arc<Engine>,
    /// Playback engines, one per buffer that has been played. `None` when no output device is
    /// available: viewing must still work.
    players: Mutex<HashMap<BufferId, Option<AudioEngine>>>,
    /// The preview player: one cached result at a time, looped.
    preview: Mutex<Option<(CacheKey, AudioEngine)>>,
    config: Config,
    /// Cut/Copy audio, shared by every open file (M1′ C).
    clipboard: Mutex<shinui_core::model::clipboard::Clipboard>,
    /// Curve transform previews (M1′ L).
    data: data::DataState,
    /// The folder browser's audition player (M1′ K), separate from the open files' players.
    audition: Mutex<Option<AudioEngine>>,
    /// The Stochastic Composer session, kept while shinui runs (decided 2026-12-11).
    stochastic: Mutex<Option<shinui_core::model::stochastic::Session>>,
    /// Streamed files whose summary is still being read: their cancel flags (M1′ J).
    streams: Mutex<HashMap<BufferId, Arc<std::sync::atomic::AtomicBool>>>,
    /// The armed input and the take in progress (PLAN.md M1′ N).
    recorder: Mutex<recording::RecState>,
}

/// What the frontend shows about a buffer.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct BufferInfo {
    buffer: BufferId,
    name: String,
    /// The file it was loaded from or saved to; `None` for a result not saved yet.
    path: Option<String>,
    channels: usize,
    sample_rate: u32,
    bits_per_sample: u16,
    frames: usize,
    /// Peak absolute sample value per channel, for the overview's vertical scale.
    peaks: Vec<f32>,
    dirty: bool,
    generation: u64,
    can_undo: bool,
    can_redo: bool,
    playback_available: bool,
    /// Each channel's number before any was removed (0-based), for the "Ch n" labels.
    original_channels: Vec<usize>,
    /// Opened streamed and read-only (over the memory limit, M1′ J).
    streamed: bool,
}

fn info(buf: &Buffer, playback_available: bool) -> BufferInfo {
    let doc = buf.doc();
    BufferInfo {
        buffer: buf.id(),
        name: buf.display_name(),
        path: doc.path.as_ref().map(|p| p.display().to_string()),
        channels: doc.channel_count(),
        sample_rate: doc.sample_rate,
        bits_per_sample: doc.bits_per_sample,
        frames: doc.len_samples(),
        peaks: (0..doc.channel_count()).map(|c| buf.caches().get(doc.source_channel(c)).map_or(0.0, |w| w.peak())).collect(),
        dirty: doc.dirty,
        generation: buf.generation(),
        can_undo: buf.history().can_undo(),
        can_redo: buf.history().can_redo(),
        playback_available,
        original_channels: (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect(),
        streamed: doc.is_streaming(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transport {
    playing: bool,
    position: usize,
}

/// Engine events for the webview.
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum UiEvent {
    #[serde(rename_all = "camelCase")]
    BufferOpened { buffer: BufferId },
    #[serde(rename_all = "camelCase")]
    BufferChanged { buffer: BufferId, generation: u64 },
    #[serde(rename_all = "camelCase")]
    JobQueued { job: u64, label: String, preview: bool },
    #[serde(rename_all = "camelCase")]
    NodeStarted { job: u64, node: u32 },
    #[serde(rename_all = "camelCase")]
    NodeProgress { job: u64, node: u32, label: String, fraction: Option<f32> },
    #[serde(rename_all = "camelCase")]
    NodeOverdue { job: u64, node: u32, seconds: u64 },
    #[serde(rename_all = "camelCase")]
    NodeDone { job: u64, node: u32, from_cache: bool, notices: Vec<String>, has_picture: bool },
    #[serde(rename_all = "camelCase")]
    JobFinished { job: u64, delivered: Vec<UiDelivery> },
    #[serde(rename_all = "camelCase")]
    JobFailed { job: u64, node: u32, reason: String, details: Vec<String>, cancelled: bool, too_many_channels: bool },
    #[serde(rename_all = "camelCase")]
    JobCancelled { job: u64 },
    #[serde(rename_all = "camelCase")]
    NeedsDecision { job: u64, pending: u64, buffer: BufferId, reason: UiReason },
    #[serde(rename_all = "camelCase")]
    JobRefused { job: u64, reason: String },
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum UiReason {
    BufferChanged,
    BufferClosed,
    #[serde(rename_all = "camelCase")]
    SampleRateDiffers { result: u32, buffer: u32 },
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum UiDelivery {
    Spliced { buffer: BufferId },
    NewBuffers { buffers: Vec<BufferId> },
    File { path: String },
    Files { paths: Vec<String> },
    FileFailed { path: String, message: String },
    Pending { pending: u64 },
    /// The result is in the cache under `key` (hex); play it with `play_result`.
    #[serde(rename_all = "camelCase")]
    Preview { node: u32, key: Option<String> },
    /// A pitch curve or formant data added under a file in OPEN (M1′ L).
    Data { item: u64, parent: Option<BufferId>, opened: bool },
}

fn ui_event(ev: EngineEvent) -> Option<UiEvent> {
    use shinui_core::engine::value::Notice;
    Some(match ev {
        EngineEvent::BufferOpened { buffer } => UiEvent::BufferOpened { buffer },
        EngineEvent::BufferChanged { buffer, generation } => UiEvent::BufferChanged { buffer, generation },
        EngineEvent::JobQueued { job, label, purpose } => {
            UiEvent::JobQueued { job: job.0, label, preview: purpose == shinui_core::cdp::JobPurpose::Preview }
        }
        EngineEvent::NodeStarted { job, node } => UiEvent::NodeStarted { job: job.0, node: node.0 },
        EngineEvent::NodeProgress { job, node, label, fraction } => UiEvent::NodeProgress { job: job.0, node: node.0, label, fraction },
        EngineEvent::NodeOverdue { job, node, seconds } => UiEvent::NodeOverdue { job: job.0, node: node.0, seconds },
        EngineEvent::NodeDone { job, node, from_cache, side } => UiEvent::NodeDone {
            job: job.0,
            node: node.0,
            from_cache,
            notices: side
                .notices
                .iter()
                .map(|n| match n {
                    Notice::ClipHeadroom { db } => format!("clipHeadroom:{db}"),
                    Notice::LanePadded { frames } => format!("lanePadded:{frames}"),
                })
                .collect(),
            has_picture: side.picture_png.is_some(),
        },
        EngineEvent::JobFinished { job, delivered } => UiEvent::JobFinished {
            job: job.0,
            delivered: delivered
                .into_iter()
                .map(|d| match d {
                    Delivery::Spliced { buffer, .. } => UiDelivery::Spliced { buffer },
                    Delivery::NewBuffers { buffers, .. } => UiDelivery::NewBuffers { buffers },
                    Delivery::File { path, .. } => UiDelivery::File { path: path.display().to_string() },
                    Delivery::Files { paths, .. } => UiDelivery::Files { paths: paths.iter().map(|p| p.display().to_string()).collect() },
                    Delivery::FileFailed { path, message, .. } => UiDelivery::FileFailed { path: path.display().to_string(), message },
                    Delivery::Pending { pending, .. } => UiDelivery::Pending { pending: pending.0 },
                    Delivery::Preview { node, key } => UiDelivery::Preview { node: node.0, key: key.map(|k| k.to_string()) },
                    Delivery::Data { item, parent, opened, .. } => UiDelivery::Data { item: item.0, parent, opened },
                })
                .collect(),
        },
        EngineEvent::JobFailed { job, node, error } => {
            let (reason, details) = describe(&error);
            let cancelled = matches!(*error, shinui_core::engine::exec::NodeError::Cancelled);
            let too_many_channels = matches!(*error, shinui_core::engine::exec::NodeError::TooManyChannels(_));
            UiEvent::JobFailed { job: job.0, node: node.0, reason, details, cancelled, too_many_channels }
        }
        EngineEvent::JobCancelled { job } => UiEvent::JobCancelled { job: job.0 },
        EngineEvent::NeedsDecision { job, pending, buffer, reason } => UiEvent::NeedsDecision {
            job: job.0,
            pending: pending.0,
            buffer,
            reason: match reason {
                DecisionReason::BufferChanged => UiReason::BufferChanged,
                DecisionReason::BufferClosed => UiReason::BufferClosed,
                DecisionReason::SampleRateDiffers { result, buffer } => UiReason::SampleRateDiffers { result, buffer },
            },
        },
        EngineEvent::JobRefused { job, error } => UiEvent::JobRefused { job: job.0, reason: describe_apply(&error, "") },
    })
}

/// One entry of the process browser.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessSummary {
    key: String,
    title: String,
    backend: &'static str,
    /// The tool's own group (CDP's Blur, Praat's Spectral, Airwindows' Reverb, …).
    group: Option<String>,
    /// shinui's own heading for it ("By category", `model::cdp::heading`).
    heading: &'static str,
    short_description: String,
    input: IoKind,
    output: IoKind,
    /// Its result always opens as a new buffer.
    new_buffer: bool,
    /// Mixer/Crossfade: only usable in the node window.
    combiner: bool,
}

fn backend_name(b: Backend) -> &'static str {
    match b {
        Backend::Cdp => "cdp",
        Backend::Praat => "praat",
        Backend::Airwindows => "airwindows",
        Backend::Native => "native",
        Backend::Builtin => "builtin",
    }
}

/// A folder under the app's Praat state folder, made if missing: where a picker row with a
/// `pick_dir` starts (Corpus Concatenative Codec's saved Draw contours, 2026-12-12). Only a
/// relative path without `..` is accepted.
/// Whether the app was started with SHINUI_TEST_DIALOGS=1 (decided 2026-12-15): then every
/// dialog takes a scripted answer from the automated tests (e2e/) instead of showing.
#[tauri::command]
fn test_dialogs() -> bool {
    std::env::var("SHINUI_TEST_DIALOGS").as_deref() == Ok("1")
}

#[tauri::command]
fn praat_pick_dir(rel: String) -> Result<String, String> {
    let rel = std::path::Path::new(&rel);
    if rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("not a folder under the Praat state folder".to_string());
    }
    let dir = shinui_core::praat::runner::state_dir().join(rel);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.display().to_string())
}

/// One output device for a device row: the key the script matches, and its label.
#[derive(serde::Serialize)]
struct AudioDevice {
    key: String,
    label: String,
}

/// The output devices a device row offers (PlayMultichannel, decided 2026-12-13): the script's
/// own helper run with `--devices-tsv` in the app's Python venv, so the list matches what the
/// script will find when it plays.
#[tauri::command]
async fn praat_audio_devices(helper: String, state: tauri::State<'_, AppState>) -> Result<Vec<AudioDevice>, String> {
    let rel = std::path::Path::new(&helper);
    if rel.is_absolute() || rel.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("not a script in the praatAudioTools folder".to_string());
    }
    let script = state.config.praat_audiotools_path().join(rel);
    let python = shinui_core::praat::runner::python_venv_interpreter(&shinui_core::praat::runner::state_dir())
        .ok_or("no Python venv (Settings ▸ Python)")?;
    tauri::async_runtime::spawn_blocking(move || {
        let dir = tempfile_dir()?;
        let out = dir.join("devices.tsv");
        let run = std::process::Command::new(&python)
            .arg(&script)
            .arg("--devices-tsv")
            .arg(&out)
            .stdin(std::process::Stdio::null())
            .output()
            .map_err(|e| e.to_string())?;
        let text = std::fs::read_to_string(&out).map_err(|_| String::from_utf8_lossy(&run.stderr).trim().to_string());
        let _ = std::fs::remove_dir_all(&dir);
        Ok(text?
            .lines()
            .filter_map(|l| {
                let mut f = l.splitn(3, '\t');
                let (_id, key, label) = (f.next()?, f.next()?, f.next()?);
                Some(AudioDevice { key: key.to_string(), label: label.to_string() })
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A fresh folder under the system temp folder, for one helper run's files.
fn tempfile_dir() -> Result<std::path::PathBuf, String> {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!("shinui-devices-{}-{stamp}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
fn list_processes(state: tauri::State<'_, AppState>) -> Vec<ProcessSummary> {
    state
        .engine
        .catalog()
        .processes
        .iter()
        .map(|d| ProcessSummary {
            key: d.key.clone(),
            title: d.title.clone(),
            backend: backend_name(d.backend()),
            group: shinui_core::model::cdp::cdp_group(d).map(|g| g.name.to_string()),
            heading: shinui_core::model::cdp::heading::heading(d),
            short_description: d.short_description.clone(),
            input: d.input,
            output: d.output,
            new_buffer: forces_new_buffer(d),
            combiner: d.backend() == Backend::Native,
        })
        .collect()
}

/// The browser's tree order: each backend's groups as that tool lists them (CDP: time-domain
/// groups, then spectral ones).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BackendGroups {
    backend: &'static str,
    groups: Vec<String>,
}

#[tauri::command]
fn process_groups() -> Vec<BackendGroups> {
    use shinui_core::model::cdp::def::Category;
    use shinui_core::model::cdp::groups_for;
    let names = |cats: &[Category]| {
        let mut out: Vec<String> = Vec::new();
        for c in cats {
            for g in groups_for(*c) {
                if !out.iter().any(|x| x == g) {
                    out.push((*g).to_string());
                }
            }
        }
        out
    };
    vec![
        BackendGroups { backend: "cdp", groups: names(&[Category::Time, Category::Pvoc]) },
        BackendGroups { backend: "praat", groups: names(&[Category::Praat]) },
        BackendGroups { backend: "airwindows", groups: names(&[Category::Airwindows]) },
    ]
}

/// The headings of "By category", in order.
#[tauri::command]
fn process_headings() -> &'static [&'static str] {
    shinui_core::model::cdp::heading::HEADINGS
}

/// The starred processes (keys), in the order they were starred.
#[tauri::command]
fn favourites() -> Vec<String> {
    shinui_core::model::cdp::favourites::load()
}

/// Stars or unstars a process and tells both windows.
#[tauri::command]
fn set_favourite(key: String, on: bool, app: tauri::AppHandle) -> Result<(), String> {
    let list = shinui_core::model::cdp::favourites::set(&key, on).map_err(|e| e.to_string())?;
    let _ = app.emit("favourites-changed", list);
    Ok(())
}

/// The 10 most recently applied processes (keys), most recent first (tui-wave's list).
#[tauri::command]
fn recent_processes() -> Vec<String> {
    shinui_core::model::cdp::recent::load_recent()
}

#[tauri::command]
fn record_recent(key: String) {
    shinui_core::model::cdp::recent::record_used(&key);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessForm {
    def: ProcessDef,
    values: Vec<ParamValue>,
}

/// The process panel's form for `buffer`'s current selection: the definition with ranges and
/// defaults adjusted to that audio (`engine::forms`), and the default values.
#[tauri::command]
fn process_form(key: String, buffer: Option<BufferId>, state: tauri::State<'_, AppState>) -> Option<ProcessForm> {
    let def = state.engine.catalog().process(&key)?.clone();
    let store = state.engine.buffers();
    let doc = buffer.and_then(|b| store.get(b)).map(|b| b.doc());
    let range = buffer.and_then(|b| shinui_core::engine::apply::process_range(&store, b, &def, false));
    let (def, values) = shinui_core::engine::forms::form_for(&def, doc, range);
    Some(ProcessForm { def, values })
}

/// The selection's pitch track, `(seconds from its start, Hz)`, for a curve-only parameter that
/// wants the sound's real pitch (`CurveAxis::PitchTrack`). Runs CDP off the UI thread.
#[tauri::command]
async fn detect_pitch(key: String, buffer: BufferId, min: f64, max: f64, state: tauri::State<'_, AppState>) -> Result<Vec<(f64, f64)>, String> {
    let def = state.engine.catalog().process(&key).ok_or("unknown process")?.clone();
    let (channels, rate) = {
        let store = state.engine.buffers();
        let (start, end) = shinui_core::engine::apply::process_range(&store, buffer, &def, false).ok_or("nothing to analyse")?;
        let doc = store.get(buffer).ok_or("the file is closed")?.doc();
        let channels: Vec<Vec<f32>> = doc.channels.iter().map(|c| c[start.min(c.len())..end.min(c.len())].to_vec()).collect();
        (channels, doc.sample_rate)
    };
    let cdp_dir = PathBuf::from(&state.config.cdp_dir);
    tauri::async_runtime::spawn_blocking(move || shinui_core::engine::pitch::detect_pitch(&cdp_dir, &channels, rate, min, max))
        .await
        .map_err(|e| e.to_string())?
}

/// Your saved presets for a process (tui-wave's preset files).
#[tauri::command]
fn user_presets(key: String, state: tauri::State<'_, AppState>) -> Vec<shinui_core::model::cdp::preset::CdpPreset> {
    let n = state.engine.catalog().process(&key).map_or(0, |d| d.params.len());
    shinui_core::model::cdp::preset::load_presets(&key, n)
}

/// Both windows reload a process's preset list on this (decided 2026-12-09: shared presets).
fn presets_changed(app: &tauri::AppHandle, key: &str) {
    let _ = app.emit("presets-changed", key);
}

#[tauri::command]
fn save_user_preset(key: String, preset: shinui_core::model::cdp::preset::CdpPreset, app: tauri::AppHandle) {
    shinui_core::model::cdp::preset::save_preset(&key, preset);
    presets_changed(&app, &key);
}

#[tauri::command]
fn delete_user_preset(key: String, name: String, app: tauri::AppHandle) {
    shinui_core::model::cdp::preset::delete_preset(&key, &name);
    presets_changed(&app, &key);
}

/// Renames one of your presets, keeping everything stored with it.
#[tauri::command]
fn rename_user_preset(key: String, from: String, to: String, app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<(), String> {
    use shinui_core::model::cdp::preset::{delete_preset, load_presets, save_preset};
    let to = to.trim().to_string();
    if to.is_empty() {
        return Err("a preset needs a name".into());
    }
    let n = state.engine.catalog().process(&key).map_or(0, |d| d.params.len());
    let list = load_presets(&key, n);
    if from != to && list.iter().any(|p| p.name == to) {
        return Err(format!("“{to}” already exists"));
    }
    if from == to {
        return Ok(());
    }
    let mut p = list.into_iter().find(|p| p.name == from).ok_or("that preset is gone")?;
    p.name = to;
    save_preset(&key, p);
    delete_preset(&key, &from);
    presets_changed(&app, &key);
    Ok(())
}

/// A process's full definition, for the process panel.
#[tauri::command]
fn process_def(key: String, state: tauri::State<'_, AppState>) -> Option<ProcessDef> {
    state.engine.catalog().process(&key).cloned()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApplyArgs {
    buffer: Option<BufferId>,
    key: String,
    values: Vec<ParamValue>,
    new_buffer: bool,
    extra_buffers: Vec<BufferId>,
    photo: Option<String>,
    pvoc_points: Option<u32>,
    pvoc_overlap: Option<u32>,
    snap_to_zero: bool,
    preview: bool,
    job_label: String,
    undo_label: String,
    /// Formant data picked for Formants Put / Oneform Put (a row in OPEN, M1′ L).
    #[serde(default)]
    formant_data: Option<u64>,
    /// The name of a result opened as a new file, when not the usual one (UPIC's kept arcs).
    #[serde(default)]
    result_name: Option<String>,
    /// The panel's current variation, for a seed at 0 (`ApplyRequest::variation`).
    #[serde(default)]
    variation: Option<u64>,
}

/// Applies or previews a process. Returns the job, or why it can't start.
#[tauri::command]
fn apply_process(args: ApplyArgs, state: tauri::State<'_, AppState>) -> Result<u64, String> {
    if let Some(b) = args.buffer {
        if let Some(buf) = state.engine.buffers().get(b) {
            not_streamed(buf.doc())?;
        }
    }
    let title = state.engine.catalog().process(&args.key).map(|d| d.title.clone()).unwrap_or_default();
    let defaults = PvocSettings::default();
    // Formant data for a Formants / Oneform Put's formant inlet (M1′ L).
    let param_inputs: Vec<Option<InputSource>> = state.engine.catalog().process(&args.key).map_or_else(Vec::new, |d| {
            shinui_core::engine::graph::param_inlets(d)
                .into_iter()
                .map(|(_, ty, required)| {
                    (required && args.formant_data.is_some()).then(|| InputSource::Data { id: shinui_core::engine::data::DataId(args.formant_data.unwrap()), ty })
                })
                .collect()
        });
    let req = ApplyRequest {
        buffer: args.buffer,
        key: args.key,
        values: args.values,
        envelopes: EnvelopeBank::default(),
        dest: if args.new_buffer { ApplyDest::NewBuffer } else { ApplyDest::Selection },
        extra_inputs: args.extra_buffers.into_iter().map(InputSource::WholeBuffer).collect(),
        param_inputs: param_inputs,
        result_name: args.result_name,
        variation: args.variation,
        photo: args.photo.map(PathBuf::from),
        pvoc: PvocSettings { points: args.pvoc_points.unwrap_or(defaults.points), overlap: args.pvoc_overlap.unwrap_or(defaults.overlap) },
        snap_to_zero: args.snap_to_zero,
        preview: args.preview,
        job_label: args.job_label,
        undo_label: args.undo_label,
    };
    state.engine.apply_process(req).map(|j| j.0).map_err(|e| describe_apply(&e, &title))
}

/// Development builds: the web inspector for the calling window (Ctrl+Shift+I).
#[tauri::command]
fn open_devtools(window: tauri::WebviewWindow) {
    #[cfg(debug_assertions)]
    window.open_devtools();
    #[cfg(not(debug_assertions))]
    let _ = window;
}

#[tauri::command]
fn cancel_job(job: u64, state: tauri::State<'_, AppState>) {
    state.engine.cancel(JobId(job));
}

/// Answers a "finished, but …" card. Returns the new buffer when opened as one.
#[tauri::command]
fn decide(pending: u64, open_as_new: bool, state: tauri::State<'_, AppState>) -> Option<BufferId> {
    let d = if open_as_new { Decision::OpenAsNewBuffer } else { Decision::Discard };
    state.engine.decide(PendingId(pending), d)
}

/// Opens a run-only process's cached result as a new file, named after the process (Wave
/// Gesture Path Performer's take, decided 2026-12-13).
#[tauri::command]
fn open_result(key: String, process: String, state: tauri::State<'_, AppState>) -> Result<Vec<BufferId>, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let name = state.engine.catalog().process(&process).map_or_else(|| process.clone(), |d| d.title.clone());
    state.engine.open_result(k, &name).ok_or_else(|| "that result is no longer cached".into())
}

/// Plays a cached result (a preview) from `from`, looped over its whole length. A new key
/// replaces what is looping, keeping the position, so a fresh render takes over seamlessly.
#[tauri::command]
fn play_result(key: String, from: Option<usize>, mix: Option<Vec<(f32, f32)>>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    let audio = out.value.audio().ok_or("that result isn't audio")?;
    let len = audio.frames();
    // A stereo monitor of a multichannel result: per channel (left, right) gains, then the
    // peak to 0.9 (Spatial Trajectory Painter's monitor, decided 2026-12-10).
    let channels: Vec<Vec<f32>> = match &mix {
        Some(gains) => {
            let mut lr = vec![vec![0.0f32; len]; 2];
            for (c, ch) in audio.channels.iter().enumerate() {
                let Some(&(gl, gr)) = gains.get(c) else { continue };
                for (i, &x) in ch.iter().enumerate() {
                    lr[0][i] += x * gl;
                    lr[1][i] += x * gr;
                }
            }
            let peak = lr.iter().flatten().fold(0.0f32, |m, x| m.max(x.abs()));
            if peak > 0.0 {
                let g = 0.9 / peak;
                lr.iter_mut().flatten().for_each(|x| *x *= g);
            }
            lr
        }
        None => audio.channels.as_ref().clone(),
    };
    let mut slot = state.preview.lock().unwrap();
    let position = slot.as_ref().map(|(_, p)| p.position.load(Ordering::Relaxed)).unwrap_or(0);
    if let Some((_, p)) = slot.as_ref() {
        p.pause();
    }
    let player = AudioEngine::try_new(channels, audio.sample_rate).ok_or("no audio output device")?;
    let start = from.unwrap_or(position).min(len.saturating_sub(1));
    player.play_looped(start, 0, len);
    *slot = Some((k, player));
    Ok(())
}

/// The Praat picture a cached result drew, as PNG bytes (empty when it drew none).
#[tauri::command]
fn result_picture(key: String, state: tauri::State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    Ok(tauri::ipc::Response::new(out.side.picture_png.clone().unwrap_or_default()))
}

/// How many score pages a cached result holds (Pitch Contour Graphic Score; 0: none).
#[tauri::command]
fn result_page_count(key: String, state: tauri::State<'_, AppState>) -> Result<usize, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    Ok(state.engine.result(k).map_or(0, |out| out.side.pages.len()))
}

/// One score page of a cached result, as PNG bytes.
#[tauri::command]
fn result_page(key: String, index: usize, state: tauri::State<'_, AppState>) -> Result<tauri::ipc::Response, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    Ok(tauri::ipc::Response::new(out.side.pages.get(index).cloned().ok_or("no such page")?))
}

/// Export all…: every page into `folder` as `<stem>_score_p01.png`… (one page: `<stem>_score.png`,
/// decided 2026-12-10). Returns how many were written.
#[tauri::command]
fn export_pages(key: String, folder: String, stem: String, state: tauri::State<'_, AppState>) -> Result<usize, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    let pages = &out.side.pages;
    let dir = PathBuf::from(folder);
    for (i, page) in pages.iter().enumerate() {
        let name = if pages.len() == 1 { format!("{stem}_score.png") } else { format!("{stem}_score_p{:02}.png", i + 1) };
        std::fs::write(dir.join(name), page).map_err(|e| e.to_string())?;
    }
    Ok(pages.len())
}

#[tauri::command]
fn stop_result(state: tauri::State<'_, AppState>) {
    if let Some((_, p)) = state.preview.lock().unwrap().take() {
        p.pause();
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewTransport {
    key: Option<String>,
    playing: bool,
    position: usize,
}

#[tauri::command]
fn result_transport(state: tauri::State<'_, AppState>) -> PreviewTransport {
    match state.preview.lock().unwrap().as_ref() {
        Some((k, p)) => PreviewTransport { key: Some(k.to_string()), playing: p.playing.load(Ordering::Relaxed), position: p.position.load(Ordering::Relaxed) },
        None => PreviewTransport { key: None, playing: false, position: 0 },
    }
}

const MIB: u64 = 1024 * 1024;

fn history_for(config: &Config) -> History {
    // Undo's sample data is capped at the resident budget, as in tui-wave.
    let bytes = config.max_resident_mb.saturating_mul(MIB);
    History::new().with_byte_limit(usize::try_from(bytes).unwrap_or(usize::MAX))
}

/// `false` only once a playback engine was tried for this buffer and no device was available.
fn playback_available(state: &AppState, buffer: BufferId) -> bool {
    state.players.lock().unwrap().get(&buffer).is_none_or(Option::is_some)
}

/// Opens `path` into memory as a new buffer. A WAV whose in-memory size exceeds
/// `max_resident_mb` is refused until disk-streamed files are wired into the GUI.
#[tauri::command]
fn open_file(path: String, app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let opened = open_path(&path, &app, &state)?;
    remember_file(&path, &app);
    Ok(opened)
}

/// Puts a file at the top of File ▸ Open Recent. A list that can't be written doesn't stop the
/// open or the save.
fn remember_file(path: &str, app: &tauri::AppHandle) {
    if let Err(e) = shinui_core::model::recent_files::record(path) {
        eprintln!("recent files: {e}");
    }
    let _ = app.emit("recent-files-changed", ());
}

/// File ▸ Open Recent's files that exist now. Off the UI thread: a network folder can be slow.
#[tauri::command(async)]
fn recent_files() -> Vec<String> {
    shinui_core::model::recent_files::load()
}

#[tauri::command]
fn clear_recent_files(app: tauri::AppHandle) -> Result<(), String> {
    shinui_core::model::recent_files::clear().map_err(|e| e.to_string())?;
    let _ = app.emit("recent-files-changed", ());
    Ok(())
}

/// Opens a file: into memory, or streamed and read-only when its decoded size is over the
/// memory limit (M1′ J, tui-wave's rule); a streamed file's summary is read in the background
/// with "stream-progress" events, then "stream-ready" (or "stream-cancelled").
fn open_path(path: &str, app: &tauri::AppHandle, state: &AppState) -> Result<BufferInfo, String> {
    let p = std::path::Path::new(path);
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) {
        // Read fresh: Settings can change it while running (2026-12-10).
        let budget = Config::load().max_resident_mb.saturating_mul(MIB);
        if let Ok(probe) = shinui_core::model::wavread::probe(p) {
            if probe.resident_bytes() > budget {
                return open_streamed(p, probe, app, state);
            }
        }
    }
    let doc = shinui_core::model::io::load_audio(p).map_err(|e| e.to_string())?;
    let mut store = state.engine.buffers();
    let id = store.insert_with_history(doc, history_for(&state.config));
    let buf = store.get(id).ok_or("buffer vanished")?;
    Ok(info(buf, true))
}

fn open_streamed(p: &std::path::Path, probe: shinui_core::model::wavread::WavInfo, app: &tauri::AppHandle, state: &AppState) -> Result<BufferInfo, String> {
    use shinui_core::model::document::Document;
    use shinui_core::model::waveform_cache::Builder;
    use std::sync::atomic::{AtomicBool, Ordering};
    let stream = Arc::new(shinui_core::model::stream::StreamedSamples::open(p).map_err(|e| e.to_string())?);
    let len = probe.frame_count.min(usize::MAX as u64) as usize;
    let (mut markers, bext) = shinui_core::model::bwf::read_markers_and_bext(p);
    for m in &mut markers {
        m.position = m.position.min(len);
    }
    let head_tail_marks: Vec<usize> = shinui_core::model::headstails::load(p, probe.sample_rate).into_iter().map(|m| m.min(len)).collect();
    let doc = Document {
        channels: Vec::new().into(),
        stream: Some(stream.clone()),
        sample_rate: probe.sample_rate,
        bits_per_sample: probe.bits_per_sample,
        path: Some(p.to_path_buf()),
        markers,
        head_tail_marks,
        bext,
        ..Document::default()
    };
    let id = state.engine.buffers().insert_streamed(doc, shinui_core::model::history::History::new());
    let cancel = Arc::new(AtomicBool::new(false));
    state.streams.lock().unwrap().insert(id, cancel.clone());
    let engine = state.engine.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        let channels = stream.channel_count();
        let total = stream.len_samples() as u64;
        let mut builders: Vec<Builder> = (0..channels).map(|_| Builder::with_capacity(total as usize)).collect();
        let mut block: Vec<Vec<f32>> = Vec::new();
        let mut at = 0u64;
        let mut last = 0.0f32;
        while at < total {
            if cancel.load(Ordering::Relaxed) {
                engine.buffers().remove(id);
                let _ = app2.emit("stream-cancelled", id);
                return;
            }
            let n = match stream.read_all_channels(at, shinui_core::model::wavread::READ_BLOCK_FRAMES, &mut block) {
                Ok(0) => break,
                Ok(n) => n,
                Err(_) => break,
            };
            for (b, ch) in builders.iter_mut().zip(&block) {
                b.push(ch);
            }
            at += n as u64;
            let f = at as f32 / total.max(1) as f32;
            if f - last >= 0.01 {
                last = f;
                let _ = app2.emit("stream-progress", (id, f));
            }
        }
        let caches = builders.into_iter().map(Builder::finish).collect();
        if let Some(b) = engine.buffers().get_mut(id) {
            b.set_caches(caches);
        }
        app2.state::<AppState>().streams.lock().unwrap().remove(&id);
        let _ = app2.emit("stream-ready", id);
    });
    let store = state.engine.buffers();
    let buf = store.get(id).ok_or("buffer vanished")?;
    Ok(info(buf, true))
}

/// Cancel: stops reading a streamed file's summary and closes it.
#[tauri::command]
fn cancel_stream(buffer: BufferId, state: tauri::State<'_, AppState>) {
    if let Some(flag) = state.streams.lock().unwrap().remove(&buffer) {
        flag.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Every open buffer, in open order.
#[tauri::command]
fn list_buffers(state: tauri::State<'_, AppState>) -> Vec<BufferInfo> {
    let ids: Vec<BufferId> = state.engine.buffers().ids();
    let available: Vec<bool> = ids.iter().map(|&id| playback_available(&state, id)).collect();
    let store = state.engine.buffers();
    ids.iter().zip(available).filter_map(|(&id, a)| store.get(id).map(|b| info(b, a))).collect()
}

/// Saves a buffer (M1′ A, decided 2026-12-09): to `path` (Save As) or its own path (Save), as
/// WAV at `bits` (16, 24, or 32 = float; default: the file's own) with optional dither. Staged
/// and renamed over the target; markers go in as cue chunks, head/tail marks in the sidecar.
#[tauri::command]
fn save_buffer(buffer: BufferId, path: Option<String>, bits: Option<u16>, dither: bool, app: tauri::AppHandle, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::model::io::{save_wav_with, save_streamed_wav, BitDepth};
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    // A streamed file: Save As streams to the new file in one pass, then the buffer becomes that
    // file, reopened (into memory if it now fits; tui-wave's rebind). Save in place is refused:
    // the source is being read.
    if doc.is_streaming() {
        let target = PathBuf::from(path.ok_or("Save doesn't work on a streamed file; use Save As")?);
        if doc.path.as_ref().is_some_and(|p| p == &target) {
            return Err("Can't save over the file being read. Pick another name.".into());
        }
        let stream = doc.stream.clone().ok_or("no stream")?;
        let depth = BitDepth::from_bits(bits.unwrap_or(doc.bits_per_sample));
        save_streamed_wav(
            stream.len_samples() as u64,
            doc.channel_count(),
            |at, n, out| stream.read_all_channels(at, n, out),
            &target,
            depth,
            dither && depth.supports_dither(),
            doc.sample_rate,
            &doc.markers,
            &doc.head_tail_marks,
            |_, _| true,
        )
        .map_err(|e| e.to_string())?;
        store.remove(buffer);
        drop(store);
        state.players.lock().unwrap().remove(&buffer);
        let reopened = open_path(&target.to_string_lossy(), &app, &state)?;
        state.engine.data().reparent(buffer, reopened.buffer);
        remember_file(&target.to_string_lossy(), &app);
        return Ok(reopened);
    }
    let save_as = path.is_some();
    let target = match path {
        Some(p) => PathBuf::from(p),
        None => doc.path.clone().ok_or("this file has no path yet; use Save As")?,
    };
    let depth = BitDepth::from_bits(bits.unwrap_or(doc.bits_per_sample));
    save_wav_with(doc, &target, depth, dither && depth.supports_dither()).map_err(|e| format!("{e}"))?;
    shinui_core::model::headstails::save(&target, &doc.head_tail_marks, doc.sample_rate);
    if save_as {
        remember_file(&target.to_string_lossy(), &app);
    }
    let view = buf.view_mut();
    view.path = Some(target);
    view.dirty = false;
    view.bits_per_sample = match depth {
        BitDepth::Int16 => 16,
        BitDepth::Int24 => 24,
        BitDepth::Float32 => 32,
    };
    Ok(info(buf, available))
}

// ---- Settings (M1′ M, decided 2026-12-10) --------------------------------------------------------

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UiSettings {
    cdp_dir: String,
    praat_bin: String,
    praat_audiotools_dir: String,
    max_resident_mb: u64,
    result_cache_gb: u32,
    keybindings: HashMap<String, Vec<String>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgramCheck {
    cdp: Option<String>,
    praat: Option<String>,
    audiotools: Option<String>,
}

#[tauri::command]
fn settings_get() -> (UiSettings, String) {
    let c = Config::load();
    (
        UiSettings {
            cdp_dir: c.cdp_dir.clone(),
            praat_bin: c.praat_bin.clone(),
            praat_audiotools_dir: c.praat_audiotools_dir.clone(),
            max_resident_mb: c.max_resident_mb,
            result_cache_gb: c.result_cache_gb,
            keybindings: c.keybindings.clone(),
        },
        CdpCatalog::user_dir().display().to_string(),
    )
}

/// Whether each program path is usable (None) or why not.
#[tauri::command]
fn settings_check(cdp_dir: String, praat_bin: String, praat_audiotools_dir: String) -> ProgramCheck {
    let cdp = shinui_core::cdp::validate_cdp_dir(std::path::Path::new(&cdp_dir)).err();
    let bin = shinui_core::praat::runner::praat_bin_for(&praat_bin);
    let praat_found = if bin.components().count() > 1 {
        bin.is_file()
    } else {
        std::env::var_os("PATH").is_some_and(|p| std::env::split_paths(&p).any(|d| d.join(&bin).is_file()))
    };
    let praat = (!praat_found).then(|| format!("{} was not found", bin.display()));
    let probe = Config { praat_audiotools_dir: praat_audiotools_dir.clone(), ..Config::default() };
    let audiotools = shinui_core::praat::runner::validate_audiotools_dir(&probe.praat_audiotools_path()).err();
    ProgramCheck { cdp, praat, audiotools }
}

/// Saves the settings; true when a program path changed (they apply after a restart).
#[tauri::command]
fn settings_save(settings: UiSettings) -> bool {
    let mut c = Config::load();
    let paths_changed = c.cdp_dir != settings.cdp_dir || c.praat_bin != settings.praat_bin || c.praat_audiotools_dir != settings.praat_audiotools_dir || c.result_cache_gb != settings.result_cache_gb;
    c.cdp_dir = settings.cdp_dir;
    c.praat_bin = settings.praat_bin;
    c.praat_audiotools_dir = settings.praat_audiotools_dir;
    c.max_resident_mb = settings.max_resident_mb.max(64);
    c.result_cache_gb = settings.result_cache_gb.max(1);
    c.keybindings = settings.keybindings;
    c.save();
    paths_changed
}

/// Reset to defaults, keeping the old file as config.toml.bak.
#[tauri::command]
fn settings_reset() {
    let _ = Config::backup_existing();
    Config::default().save();
}

#[tauri::command]
fn restart_app(app: tauri::AppHandle) {
    app.restart();
}

/// Opens a folder in the file manager (created first if missing).
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    std::process::Command::new("xdg-open").arg(&path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

// ---- Files and buffers (M1′ K, decided 2026-12-10) -----------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirEntry {
    name: String,
    path: String,
    dir: bool,
    /// An audio file's header: rate, depth, channels, length. None for folders or unreadable files.
    info: Option<HeaderRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HeaderRow {
    sample_rate: u32,
    bits_per_sample: u16,
    channels: usize,
    frames: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DirListing {
    path: String,
    parent: Option<String>,
    entries: Vec<DirEntry>,
}

/// A folder's sub-folders and the audio files shinui opens, hidden entries left out; folders
/// first, each group by name. `None`: the home folder.
#[tauri::command]
async fn list_dir(path: Option<String>) -> Result<DirListing, String> {
    use shinui_core::model::io::{probe_header, IMPORT_EXTENSIONS};
    let dir = match path {
        Some(p) => PathBuf::from(p),
        None => std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/")),
    };
    let mut entries = Vec::new();
    for e in std::fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = e.path();
        // Follows links, so a linked folder lists as a folder.
        let is_dir = path.is_dir();
        let audio = !is_dir && path.extension().is_some_and(|x| IMPORT_EXTENSIONS.contains(&x.to_string_lossy().to_ascii_lowercase().as_str()));
        if !is_dir && !audio {
            continue;
        }
        let info = if audio {
            probe_header(&path).map(|h| HeaderRow { sample_rate: h.sample_rate, bits_per_sample: h.bits_per_sample, channels: h.channels, frames: h.frames })
        } else {
            None
        };
        entries.push(DirEntry { name, path: path.to_string_lossy().into_owned(), dir: is_dir, info });
    }
    entries.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(DirListing {
        path: dir.to_string_lossy().into_owned(),
        parent: dir.parent().map(|p| p.to_string_lossy().into_owned()),
        entries,
    })
}

/// A new name in the same folder; refuses a name that's taken or isn't a plain name.
fn renamed(from: &std::path::Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim();
    if name.is_empty() || name.contains('/') || name == "." || name == ".." {
        return Err("Not a file name.".into());
    }
    let to = from.with_file_name(name);
    if to != from && to.exists() {
        return Err(format!("{name} already exists."));
    }
    Ok(to)
}

/// Renames a file or folder on disk (with an audio file's .headstails sidecar). Open files at
/// that path follow it. Returns the new path.
#[tauri::command]
fn rename_path(path: String, name: String, state: tauri::State<'_, AppState>) -> Result<String, String> {
    let from = PathBuf::from(&path);
    let to = renamed(&from, &name)?;
    if to == from {
        return Ok(path);
    }
    std::fs::rename(&from, &to).map_err(|e| e.to_string())?;
    if to.is_file() {
        shinui_core::model::headstails::rename_sidecar(&from, &to);
    }
    let mut store = state.engine.buffers();
    for id in store.ids() {
        if let Some(b) = store.get_mut(id) {
            let doc = b.view_mut();
            // A renamed folder moves every open file inside it.
            if let Some(p) = doc.path.as_ref().and_then(|p| moved_path(p, &from, &to)) {
                doc.path = Some(p);
            }
        }
    }
    Ok(to.to_string_lossy().into_owned())
}

/// Where `path` is after `from` was renamed to `to`: the item itself, or something inside a
/// renamed folder. `join("")` would add a trailing separator, so the item maps to `to` as is.
fn moved_path(path: &std::path::Path, from: &std::path::Path, to: &std::path::Path) -> Option<PathBuf> {
    let rest = path.strip_prefix(from).ok()?;
    Some(if rest.as_os_str().is_empty() { to.to_path_buf() } else { to.join(rest) })
}

/// Renames an open file: on disk when it has a path (tui-wave's rule), else only its name.
#[tauri::command]
fn rename_buffer(buffer: BufferId, name: String, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let available = playback_available(&state, buffer);
    let path = state.engine.buffers().get(buffer).ok_or("that buffer is no longer open")?.doc().path.clone();
    match path {
        Some(p) => {
            rename_path(p.to_string_lossy().into_owned(), name, state.clone())?;
        }
        None => {
            let name = name.trim();
            if name.is_empty() {
                return Err("Not a file name.".into());
            }
            state.engine.buffers().get_mut(buffer).ok_or("buffer vanished")?.set_name(name);
        }
    }
    let store = state.engine.buffers();
    Ok(info(store.get(buffer).ok_or("buffer vanished")?, available))
}

/// Moves a file or folder to the system Trash (an audio file's .headstails sidecar too).
#[tauri::command]
fn trash_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let sidecar = p.with_extension("headstails");
    trash::delete(&p).map_err(|e| e.to_string())?;
    if p.extension().is_some_and(|e| e != "headstails") && sidecar.is_file() {
        let _ = trash::delete(&sidecar);
    }
    Ok(())
}

/// Show in File Manager: selects the item in the desktop's file manager when it supports the
/// freedesktop call, else opens its folder.
#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    let uri = format!("file://{}", p.to_string_lossy());
    let shown = std::process::Command::new("dbus-send")
        .args(["--session", "--print-reply", "--dest=org.freedesktop.FileManager1", "/org/freedesktop/FileManager1", "org.freedesktop.FileManager1.ShowItems"])
        .arg(format!("array:string:{uri}"))
        .arg("string:")
        .output()
        .is_ok_and(|o| o.status.success());
    if shown {
        return Ok(());
    }
    let folder = p.parent().map(|d| d.to_path_buf()).unwrap_or(p);
    std::process::Command::new("xdg-open").arg(folder).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Reads an open file from disk again (samples, markers, metadata, depth) and starts a fresh
/// undo history: the old commands hold samples from before (tui-wave's Reload).
#[tauri::command]
fn reload_buffer(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let path = {
        let store = state.engine.buffers();
        let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
        not_streamed(doc)?;
        doc.path.clone().ok_or("this file has never been saved")?
    };
    let fresh = shinui_core::model::io::load_audio(&path).map_err(|e| e.to_string())?;
    if let Some(Some(p)) = state.players.lock().unwrap().remove(&buffer) {
        p.pause();
    }
    let history = history_for(&state.config);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("buffer vanished")?;
    buf.edit_samples(|doc, h| {
        *doc = fresh;
        *h = history;
    });
    let out = info(buf, true);
    Ok(out)
}

/// Audition: plays a file from the folder browser without opening it. WAVs play off disk (any
/// size); FLAC and AIFF are decoded first. Pauses whatever else plays.
#[tauri::command]
fn audition_play(path: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    use shinui_core::model::dsp::Fold;
    audition_stop(state.clone());
    for p in state.players.lock().unwrap().values().flatten() {
        p.pause();
    }
    let p = PathBuf::from(&path);
    let engine = if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) {
        let stream = Arc::new(shinui_core::model::stream::StreamedSamples::open(&p).map_err(|e| e.to_string())?);
        let rate = stream.info().sample_rate;
        let channels = stream.channel_count();
        let e = AudioEngine::try_new_streamed(stream, rate).ok_or("no audio output device")?;
        // No peaks without reading the file: every channel counts as live (the quieter fold).
        e.set_fold(Fold::from_peaks(&vec![1.0; channels]));
        e
    } else {
        let doc = shinui_core::model::io::load_audio(&p).map_err(|e| e.to_string())?;
        let e = AudioEngine::try_new_lazy(doc.sample_rate).ok_or("no audio output device")?;
        e.set_fold(Fold::from_channels(&doc.channels));
        e.load_if_needed(&doc.channels);
        e
    };
    engine.play(0);
    *state.audition.lock().unwrap() = Some(engine);
    Ok(())
}

#[tauri::command]
fn audition_stop(state: tauri::State<'_, AppState>) {
    if let Some(e) = state.audition.lock().unwrap().take() {
        e.pause();
    }
}

// ---- Export (M1′ B, decided 2026-12-10) ----------------------------------------------------------

/// Why `buffer` can't be exported in this format (None: it can). `bitrate` picks MP3.
#[tauri::command]
fn export_blocker(buffer: BufferId, bitrate: Option<u16>, state: tauri::State<'_, AppState>) -> Result<Option<String>, String> {
    use shinui_core::model::export::{blocker, ExportSettings};
    use shinui_core::model::io::BitDepth;
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    let settings = match bitrate {
        Some(b) => ExportSettings::Mp3 { bitrate_kbps: b },
        None => ExportSettings::Flac { depth: BitDepth::Int24, dither: false },
    };
    Ok(blocker(doc, settings))
}

/// Export… : the whole file as FLAC (`bits` 16 or 24) or MP3 (`bitrate`).
#[tauri::command]
fn export_file(buffer: BufferId, path: String, bits: Option<u16>, bitrate: Option<u16>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    use shinui_core::model::export::{export, ExportSettings};
    use shinui_core::model::io::BitDepth;
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    not_streamed(doc)?;
    let settings = match bitrate {
        Some(b) => ExportSettings::Mp3 { bitrate_kbps: b },
        None => ExportSettings::Flac { depth: BitDepth::from_bits(bits.unwrap_or(24)), dither: false },
    };
    export(doc, std::path::Path::new(&path), settings).map_err(|e| e.to_string())
}

/// What an export into a folder would write, and how many of those files exist already.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportPlan {
    files: Vec<String>,
    existing: usize,
}
fn plan_of(paths: &[PathBuf]) -> ExportPlan {
    ExportPlan {
        files: paths.iter().map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()).collect(),
        existing: paths.iter().filter(|p| p.exists()).count(),
    }
}
fn channel_modes(modes: &[String]) -> Vec<shinui_core::model::channel_export::ChannelExportMode> {
    use shinui_core::model::channel_export::ChannelExportMode as M;
    modes.iter().map(|m| match m.as_str() { "skip" => M::Skip, "pair" => M::PairWithNext, _ => M::Mono }).collect()
}

#[tauri::command]
fn export_regions_plan(buffer: BufferId, folder: String, subfolder: String, base: String, state: tauri::State<'_, AppState>) -> Result<ExportPlan, String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    let dir = PathBuf::from(folder).join(subfolder);
    Ok(plan_of(&shinui_core::model::region_export::region_paths(doc, &dir, &base)))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn export_regions(
    buffer: BufferId,
    folder: String,
    subfolder: String,
    base: String,
    bits: u16,
    dither: bool,
    limit_ms: Option<f64>,
    normalize_db: Option<f32>,
    fade_in_ms: Option<f64>,
    fade_out_ms: Option<f64>,
    state: tauri::State<'_, AppState>,
) -> Result<usize, String> {
    use shinui_core::model::io::BitDepth;
    use shinui_core::model::region_export::{export_regions, RegionOptions};
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    not_streamed(doc)?;
    let dir = PathBuf::from(folder).join(subfolder);
    let depth = BitDepth::from_bits(bits);
    let opts = RegionOptions { limit_length_ms: limit_ms, normalize_db, fade_in_ms, fade_out_ms };
    export_regions(doc, &dir, &base, depth, dither && depth.supports_dither(), opts).map(|f| f.len()).map_err(|e| e.to_string())
}

/// Export Channels' starting point: tui-wave's default modes per channel, and the channels'
/// original numbers (names keep them after Remove Empty Channels).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelsStart {
    modes: Vec<String>,
    original_channels: Vec<usize>,
    stem: String,
}
#[tauri::command]
fn export_channels_start(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<ChannelsStart, String> {
    use shinui_core::model::channel_export::{default_modes_for, ChannelExportMode as M};
    let store = state.engine.buffers();
    let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    let originals: Vec<usize> = (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect();
    let modes = default_modes_for(&originals).into_iter().map(|m| match m { M::Mono => "mono", M::Skip => "skip", M::PairWithNext => "pair" }.to_string()).collect();
    Ok(ChannelsStart { modes, original_channels: originals, stem: buf.stem() })
}

#[tauri::command]
fn export_channels_plan(buffer: BufferId, folder: String, subfolder: String, modes: Vec<String>, state: tauri::State<'_, AppState>) -> Result<ExportPlan, String> {
    use shinui_core::model::channel_export::plan_for;
    let store = state.engine.buffers();
    let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    let originals: Vec<usize> = (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect();
    let dir = PathBuf::from(folder).join(subfolder);
    let stem = buf.stem();
    let paths: Vec<PathBuf> = plan_for(&channel_modes(&modes), &originals).iter().map(|f| dir.join(format!("{stem}_{}.wav", f.suffix))).collect();
    Ok(plan_of(&paths))
}

#[tauri::command]
fn export_channels(buffer: BufferId, folder: String, subfolder: String, modes: Vec<String>, state: tauri::State<'_, AppState>) -> Result<usize, String> {
    use shinui_core::model::channel_export::{export_streaming, plan_for};
    use shinui_core::model::io::BitDepth;
    let store = state.engine.buffers();
    let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    let originals: Vec<usize> = (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect();
    let files = plan_for(&channel_modes(&modes), &originals);
    if files.is_empty() {
        return Err("Every channel is set to Skip.".into());
    }
    let dir = PathBuf::from(folder).join(subfolder);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let total = doc.len_samples() as u64;
    let stream = doc.stream.clone();
    let read = |first: u64, frames: usize, out: &mut Vec<Vec<f32>>| -> std::io::Result<usize> {
        if let Some(st) = &stream {
            return st.read_all_channels(first, frames, out);
        }
        let s = first as usize;
        let e = (s + frames).min(doc.len_samples());
        out.clear();
        for ch in doc.channels.iter() {
            out.push(ch[s.min(e)..e].to_vec());
        }
        Ok(e.saturating_sub(s))
    };
    export_streaming(total, read, &files, &dir, &buf.stem(), BitDepth::from_bits(doc.bits_per_sample), doc.sample_rate, &doc.markers, &doc.head_tail_marks, |_, _| true)
        .map_err(|e| e.to_string())
}

// ---- Markers (M1′ E, decided 2026-12-09) -------------------------------------------------------

#[derive(Serialize, Clone)]
struct UiMarker {
    position: usize,
    label: String,
}

#[tauri::command]
fn markers(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<Vec<UiMarker>, String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    Ok(doc.markers.iter().map(|m| UiMarker { position: m.position, label: m.label.clone() }).collect())
}

/// The head/tail marks, in order (even index = Head, odd = Tail; M1′ F).
#[tauri::command]
fn head_tail_marks(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<Vec<usize>, String> {
    let store = state.engine.buffers();
    Ok(store.get(buffer).ok_or("that buffer is no longer open")?.doc().head_tail_marks.clone())
}

/// One head/tail mark edit as an undo step: insert at `position`, delete the one there, move it
/// to `to`, or clear them all.
#[tauri::command]
fn head_tail_edit(buffer: BufferId, op: String, position: usize, to: Option<usize>, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::commands::head_tail_mark::*;
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    let doc = buf.doc();
    let position = position.min(doc.len_samples());
    let cmd = match op.as_str() {
        "insert" if doc.head_tail_marks.contains(&position) => return Ok(info(buf, available)),
        "insert" => insert_head_tail_mark_command(position),
        "delete" => delete_head_tail_mark_command(position),
        "move" => {
            let to = to.ok_or("no target")?.min(doc.len_samples());
            if to == position || doc.head_tail_marks.contains(&to) {
                return Ok(info(buf, available));
            }
            move_head_tail_mark_command(position, to)
        }
        "clear" if doc.head_tail_marks.is_empty() => return Ok(info(buf, available)),
        "clear" => clear_head_tail_marks_command(),
        _ => return Err(format!("unknown head/tail edit {op}")),
    };
    buf.apply_marks(cmd);
    Ok(info(buf, available))
}

/// One marker edit as an undo step: insert at `position` ("Marker N"), delete the one at
/// `position`, rename it, or move it to `to`. Returns the buffer's info.
#[tauri::command]
fn marker_edit(buffer: BufferId, op: String, position: usize, label: Option<String>, to: Option<usize>, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::commands::marker::*;
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    let doc = buf.doc();
    let position = position.min(doc.len_samples());
    let cmd = match op.as_str() {
        "insert" => {
            if doc.markers.iter().any(|m| m.position == position) {
                return Ok(info(buf, available));
            }
            insert_marker_command(position, label.unwrap_or_else(|| format!("Marker {}", doc.markers.len() + 1)))
        }
        "delete" => delete_marker_command(position),
        "rename" => rename_marker_command(position, label.ok_or("a marker needs a name")?),
        "move" => {
            let m = doc.markers.iter().find(|m| m.position == position).ok_or("no marker there")?;
            let to = to.ok_or("no target")?.min(doc.len_samples());
            if to == position {
                return Ok(info(buf, available));
            }
            move_marker_command(position, to, m.label.clone())
        }
        _ => return Err(format!("unknown marker edit {op}")),
    };
    buf.apply_marks(cmd);
    Ok(info(buf, available))
}

/// Markers at every transient of the file not already marked, as one undo step (tui-wave's
/// `handle_auto_insert_markers`). Returns how many were added.
#[tauri::command]
fn markers_at_transients(buffer: BufferId, threshold_db: f32, state: tauri::State<'_, AppState>) -> Result<(BufferInfo, usize), String> {
    use shinui_core::model::document::Marker;
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    let doc = buf.doc();
    let mut next = doc.markers.len() + 1;
    let mut add: Vec<Marker> = Vec::new();
    for pos in doc.find_all_rising_edges(threshold_db) {
        if doc.markers.iter().any(|m| m.position == pos) || add.iter().any(|m| m.position == pos) {
            continue;
        }
        add.push(Marker { position: pos, label: format!("Marker {next}") });
        next += 1;
    }
    let n = add.len();
    if n > 0 {
        buf.apply_marks(shinui_core::commands::marker::auto_insert_markers_command(add));
    }
    Ok((info(buf, available), n))
}

/// What an analysis's cached result found: its marks, (seconds into its input, name), and its
/// report (CHORD DETECTION, decided 2026-12-10).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultFindings {
    marks: Vec<(f64, String)>,
    report: Option<String>,
}

#[tauri::command]
fn result_findings(key: String, state: tauri::State<'_, AppState>) -> Result<ResultFindings, String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    Ok(ResultFindings { marks: out.side.marks.clone(), report: out.side.report.clone() })
}

/// "Add chord markers": a cached result's marks as markers, `from` frames into the file (where
/// its input started), one undo step. Positions already marked are skipped. Returns how many.
#[tauri::command]
fn add_result_markers(buffer: BufferId, key: String, from: usize, state: tauri::State<'_, AppState>) -> Result<(BufferInfo, usize), String> {
    use shinui_core::model::document::Marker;
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let marks = state.engine.result(k).ok_or("that result is no longer cached")?.side.marks.clone();
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    let doc = buf.doc();
    let (rate, len) = (f64::from(doc.sample_rate), doc.len_samples());
    let mut add: Vec<Marker> = Vec::new();
    for (secs, name) in marks {
        let pos = (from + (secs.max(0.0) * rate).round() as usize).min(len);
        if doc.markers.iter().any(|m| m.position == pos) || add.iter().any(|m| m.position == pos) {
            continue;
        }
        add.push(Marker { position: pos, label: name });
    }
    let n = add.len();
    if n > 0 {
        buf.apply_marks(shinui_core::commands::marker::auto_insert_markers_command(add));
    }
    Ok((info(buf, available), n))
}

/// The next (`forward`) or previous rising edge from `from`, if any.
#[tauri::command]
fn rising_edge(buffer: BufferId, from: usize, forward: bool, threshold_db: f32, state: tauri::State<'_, AppState>) -> Result<Option<usize>, String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    Ok(if forward { doc.find_next_rising_edge(from, threshold_db) } else { doc.find_previous_rising_edge(from, threshold_db) })
}

// ---- Built-in processes (M1′ D, decided 2026-12-09) ---------------------------------------------

/// What Apply of a built-in did: the buffer as it is now (with its cursor and selection), or the
/// new file it opened.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuiltinApplied {
    info: BufferInfo,
    cursor: usize,
    selection: Option<(usize, usize)>,
    opened: Option<BufferInfo>,
}

/// Applies a built-in to the selection (or the whole file): an undoable edit of the buffer, or
/// with `new_buffer` (and always for the mixes) a new file holding the result.
#[tauri::command]
fn apply_builtin(buffer: BufferId, key: String, values: Vec<ParamValue>, new_buffer: bool, state: tauri::State<'_, AppState>) -> Result<BuiltinApplied, String> {
    use shinui_core::model::cdp::builtin::{self, Outcome};
    use shinui_core::model::document::{Document, Marker};
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    // A streamed file: only Remove Empty Channels, on the summary's peaks, as a channel-map
    // change (tui-wave's streamed path; undo is free).
    if doc.is_streaming() {
        if key != builtin::REMOVE_EMPTY {
            return Err("that doesn't work on a streamed file".into());
        }
        let thr = match values.first() {
            Some(ParamValue::Number(x)) => *x as f32,
            _ => -48.0,
        };
        let gone = shinui_core::model::dsp::channels_below_peaks(&logical_peaks(buf), thr);
        if gone.is_empty() {
            return Err("No channel is below the threshold.".into());
        }
        if gone.len() == doc.channel_count() {
            return Err("Every channel is below the threshold; nothing would be left.".into());
        }
        let buf = store.get_mut(buffer).ok_or("buffer vanished")?;
        buf.apply(shinui_core::commands::remove_channels::remove_streamed_channels_command(gone));
        let d = buf.doc();
        let out = BuiltinApplied { info: info(buf, available), cursor: d.cursor, selection: d.selection.map(|s| s.normalized()), opened: None };
        drop(store);
        state.players.lock().unwrap().remove(&buffer);
        return Ok(out);
    }
    let whole = (0, doc.len_samples());
    let range = if builtin::is_whole_file(&key) { whole } else { selected_range(doc).map_or(whole, |r| (r.start, r.end)) };
    let title = state.engine.catalog().process(&key).map_or_else(|| key.clone(), |d| d.title.clone());
    let stem = buf.stem();
    let (rate0, ch0) = (doc.sample_rate, doc.channel_count());
    // A new file: the range on its own (with its markers), processed whole.
    let opened_doc = match builtin::run(&key, &values, doc, range)? {
        Outcome::NewDoc(d) => Some(d),
        Outcome::Edit(cmd) if !new_buffer => {
            drop(cmd);
            None
        }
        Outcome::Edit(_) => {
            let markers = doc.markers.iter().filter(|m| m.position >= range.0 && m.position < range.1).map(|m| Marker { position: m.position - range.0, label: m.label.clone() }).collect();
            let mut d = Document { channels: doc.slice(range.0..range.1).into(), sample_rate: doc.sample_rate, bits_per_sample: doc.bits_per_sample, dirty: true, markers, ..Document::default() };
            let len = d.len_samples();
            if let Outcome::Edit(mut c) = builtin::run(&key, &values, &d, (0, len))? {
                c.execute(&mut d);
            }
            Some(d)
        }
    };
    if let Some(d) = opened_doc {
        let id = store.insert_with_history(d, history_for(&state.config));
        let nb = store.get_mut(id).ok_or("buffer vanished")?;
        nb.set_name(format!("{stem} \u{2013} {title}"));
        let opened = info(nb, true);
        let src = store.get(buffer).ok_or("buffer vanished")?;
        let d = src.doc();
        return Ok(BuiltinApplied { info: info(src, available), cursor: d.cursor, selection: d.selection.map(|s| s.normalized()), opened: Some(opened) });
    }
    let buf = store.get_mut(buffer).ok_or("buffer vanished")?;
    let Outcome::Edit(cmd) = builtin::run(&key, &values, buf.doc(), range)? else { unreachable!("handled above") };
    buf.apply(cmd);
    let d = buf.doc();
    let changed_shape = d.sample_rate != rate0 || d.channel_count() != ch0;
    let out = BuiltinApplied { info: info(buf, available), cursor: d.cursor, selection: d.selection.map(|s| s.normalized()), opened: None };
    drop(store);
    // The player reads the rate and width once: a new one is made on the next Play.
    if changed_shape {
        state.players.lock().unwrap().remove(&buffer);
    }
    Ok(out)
}

/// What the panel shows about a built-in on this buffer: the file's channels and their original
/// numbers, Auto-trim's measured threshold and summary, Remove Empty Channels' count.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BuiltinInfo {
    channels: usize,
    original_channels: Vec<usize>,
    sample_rate: u32,
    bits: u16,
    measured_threshold: Option<f32>,
    /// Auto-trim: seconds of silence it would remove, of how many, in how many inner gaps.
    trim: Option<(f64, f64, usize)>,
    /// Remove Empty Channels: how many would go.
    empty: Option<usize>,
}

#[tauri::command]
fn builtin_info(buffer: BufferId, key: String, values: Vec<ParamValue>, method: Option<usize>, state: tauri::State<'_, AppState>) -> Result<BuiltinInfo, String> {
    use shinui_core::model::cdp::builtin;
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    let whole = (0, doc.len_samples());
    let range = selected_range(doc).map_or(whole, |r| (r.start, r.end));
    let rate = f64::from(doc.sample_rate.max(1));
    Ok(BuiltinInfo {
        channels: doc.channel_count(),
        original_channels: (0..doc.channel_count()).map(|c| doc.original_channel_number(c)).collect(),
        sample_rate: doc.sample_rate,
        bits: doc.bits_per_sample,
        measured_threshold: (key == builtin::AUTO_TRIM).then(|| builtin::measured_threshold(doc, range, method.unwrap_or(0))).flatten(),
        trim: (key == builtin::AUTO_TRIM)
            .then(|| builtin::auto_trim_plan(&values, doc, range).map_or((0.0, (range.1 - range.0) as f64 / rate, 0), |p| (p.silence_frames as f64 / rate, (range.1 - range.0) as f64 / rate, p.gaps))),
        empty: (key == builtin::REMOVE_EMPTY).then(|| {
            let thr = match values.first() {
                Some(ParamValue::Number(x)) => *x as f32,
                _ => -48.0,
            };
            if doc.is_streaming() {
                shinui_core::model::dsp::channels_below_peaks(&logical_peaks(store.get(buffer).unwrap()), thr).len()
            } else {
                shinui_core::model::dsp::channels_below(&doc.channels, thr).len()
            }
        }),
    })
}

/// Each channel's peak from the summary, by channel as shown (a streamed file's map applied).
fn logical_peaks(buf: &shinui_core::engine::Buffer) -> Vec<f32> {
    let doc = buf.doc();
    (0..doc.channel_count()).map(|c| buf.caches().get(doc.source_channel(c)).map_or(0.0, |w| w.peak())).collect()
}

/// Edits need the samples in memory: a streamed file refuses them (tui-wave's allowlist).
fn not_streamed(doc: &shinui_core::model::document::Document) -> Result<(), String> {
    if doc.is_streaming() {
        Err("that doesn't work on a streamed file".into())
    } else {
        Ok(())
    }
}

// ---- Edit (M1′ C, decided 2026-12-09) ------------------------------------------------------------

/// What the clipboard holds, for the Paste panel's comparison.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardInfo {
    sample_rate: u32,
    channels: usize,
    frames: usize,
}

fn selected_range(doc: &shinui_core::model::document::Document) -> Option<std::ops::Range<usize>> {
    let sel = doc.selection?;
    let (a, b) = sel.normalized();
    (a < b).then_some(a..b.min(doc.len_samples()))
}

#[tauri::command]
fn clipboard_info(state: tauri::State<'_, AppState>) -> Option<ClipboardInfo> {
    let clip = state.clipboard.lock().unwrap();
    (!clip.is_empty()).then(|| ClipboardInfo { sample_rate: clip.sample_rate, channels: clip.channels.len(), frames: clip.channels[0].len() })
}

/// Copy: the selection to the clipboard. Nothing selected: nothing happens.
#[tauri::command]
fn edit_copy(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    not_streamed(doc)?;
    if let Some(r) = selected_range(doc) {
        state.clipboard.lock().unwrap().set(doc.slice(r), doc.sample_rate);
    }
    Ok(())
}

/// Cut (`cut`) or Delete: removes the selection as one undo step; Cut also fills the clipboard.
#[tauri::command]
fn edit_remove(buffer: BufferId, cut: bool, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::commands::{cut::cut_command, delete::delete_command};
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    if let Some(r) = selected_range(buf.doc()) {
        if cut {
            let removed = std::sync::Arc::new(buf.doc().slice(r.clone()));
            state.clipboard.lock().unwrap().set(removed.clone(), buf.doc().sample_rate);
            buf.apply(cut_command(r, removed));
        } else {
            buf.apply(delete_command(r));
        }
    }
    Ok(info(buf, available))
}

/// One target channel's source in a routed paste: a clipboard channel, the sum of all, or silence.
#[derive(serde::Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum PasteSource {
    Clip(usize),
    All,
    Silence,
}

/// Paste at the cursor, replacing a selection. `resample` converts the clipboard to the file's
/// rate first; `routing` (one entry per channel of the file) maps the clipboard's channels.
#[tauri::command]
fn edit_paste(buffer: BufferId, resample: bool, routing: Option<Vec<PasteSource>>, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::commands::{delete::delete_command, paste::paste_command, resample::resample_channels};
    let (clip, clip_rate) = {
        let c = state.clipboard.lock().unwrap();
        if c.is_empty() {
            return Err("the clipboard is empty".into());
        }
        (c.channels.clone(), c.sample_rate)
    };
    let available = playback_available(&state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(buf.doc())?;
    let rate = buf.doc().sample_rate;
    let mut data: std::sync::Arc<Vec<Vec<f32>>> = if resample && clip_rate != rate {
        std::sync::Arc::new(resample_channels(&clip, rate as f64 / clip_rate as f64))
    } else {
        clip
    };
    if let Some(routes) = routing {
        let len = data[0].len();
        let routed: Vec<Vec<f32>> = routes
            .iter()
            .map(|r| match *r {
                PasteSource::Clip(i) => data.get(i).cloned().unwrap_or_else(|| vec![0.0; len]),
                PasteSource::All => (0..len).map(|k| data.iter().map(|c| c[k]).sum()).collect(),
                PasteSource::Silence => vec![0.0; len],
            })
            .collect();
        data = std::sync::Arc::new(routed);
    }
    if let Some(r) = selected_range(buf.doc()) {
        buf.apply(delete_command(r));
    }
    let at = buf.doc().cursor.min(buf.doc().len_samples());
    buf.apply(paste_command(at, data));
    Ok(info(buf, available))
}

/// A new file from the selection (or the whole file) of `buffer`: all channels (`channel` None,
/// "<name> copy") or one ("<name> L" / "<name> R"). Markers inside the range come along.
#[tauri::command]
fn new_file_from(buffer: BufferId, channel: Option<usize>, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    use shinui_core::model::document::Document;
    let mut store = state.engine.buffers();
    let src = store.get(buffer).ok_or("that buffer is no longer open")?;
    not_streamed(src.doc())?;
    let doc = src.doc();
    let range = selected_range(doc).unwrap_or(0..doc.len_samples());
    let mut channels = doc.slice(range.clone());
    if let Some(c) = channel {
        if c >= channels.len() {
            return Err("this file has no such channel".into());
        }
        channels = vec![channels.swap_remove(c)];
    }
    let suffix = match channel {
        None => "copy".to_string(),
        Some(0) => "L".into(),
        Some(1) => "R".into(),
        Some(c) => format!("{}", c + 1),
    };
    let base = format!("{} {}", src.stem(), suffix);
    let names: Vec<String> = store.iter().map(|b| b.display_name()).collect();
    let mut name = base.clone();
    let mut n = 2;
    while names.contains(&name) {
        name = format!("{base} {n}");
        n += 1;
    }
    let markers = doc
        .markers
        .iter()
        .filter(|m| range.contains(&m.position))
        .map(|m| shinui_core::model::document::Marker { position: m.position - range.start, label: m.label.clone() })
        .collect();
    let new = Document { channels: channels.into(), sample_rate: doc.sample_rate, dirty: true, markers, ..Document::default() };
    let id = store.insert_with_history(new, history_for(&state.config));
    let buf = store.get_mut(id).ok_or("buffer vanished")?;
    buf.set_name(name);
    Ok(info(buf, true))
}

/// A selection's edges moved to the nearest zero crossings (tui-wave's snap; decided 2026-12-09).
#[tauri::command]
fn snap_range(buffer: BufferId, start: usize, end: usize, state: tauri::State<'_, AppState>) -> Result<(usize, usize), String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    if doc.is_streaming() {
        return Ok((start, end));
    }
    Ok(doc.snap_range_to_zero_crossing(start, end))
}

#[tauri::command]
fn buffer_info(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let available = playback_available(&state, buffer);
    let store = state.engine.buffers();
    store.get(buffer).map(|b| info(b, available)).ok_or_else(|| "that buffer is no longer open".into())
}

/// Closes a buffer and drops its playback engine. Closing one that is already gone is not an
/// error. Asking about unsaved changes is the frontend's job, before it calls this.
#[tauri::command]
fn close_buffer(buffer: BufferId, state: tauri::State<'_, AppState>) {
    if let Some(Some(player)) = state.players.lock().unwrap().remove(&buffer) {
        player.pause();
    }
    state.engine.buffers().remove(buffer);
    // Its pitch curves and formant data close with it (decided 2026-12-10).
    let mut data = state.engine.data();
    for id in data.children(buffer) {
        data.remove(id);
    }
}

#[tauri::command]
fn undo(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    step_history(buffer, &state, true)
}

#[tauri::command]
fn redo(buffer: BufferId, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    step_history(buffer, &state, false)
}

fn step_history(buffer: BufferId, state: &AppState, undo: bool) -> Result<BufferInfo, String> {
    let available = playback_available(state, buffer);
    let mut store = state.engine.buffers();
    let buf = store.get_mut(buffer).ok_or("that buffer is no longer open")?;
    if undo {
        buf.undo();
    } else {
        buf.redo();
    }
    Ok(info(buf, available))
}

/// Keeps the engine's view of the selection and cursor in step with the editor's, so that an
/// apply processes what the user sees selected.
#[tauri::command]
fn set_selection(buffer: BufferId, cursor: usize, start: Option<usize>, end: Option<usize>, state: tauri::State<'_, AppState>) {
    let mut store = state.engine.buffers();
    if let Some(buf) = store.get_mut(buffer) {
        let doc = buf.view_mut();
        doc.cursor = cursor;
        doc.selection = match (start, end) {
            (Some(s), Some(e)) if s != e => Some(Selection { start: s, end: e }),
            _ => None,
        };
    }
}

/// Min/max pairs for `columns` screen columns of `channel`, starting at frame `start` and
/// covering `frames_per_column` frames each. Columns past the end of the file are NaN.
#[tauri::command]
fn peaks(
    buffer: BufferId,
    channel: usize,
    start: f64,
    frames_per_column: f64,
    columns: usize,
    state: tauri::State<'_, AppState>,
) -> Result<Response, String> {
    let store = state.engine.buffers();
    let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
    let doc = buf.doc();
    if channel >= doc.channel_count() {
        return Err("channel out of range".into());
    }
    // A streamed file still being read has no summary yet: nothing to draw.
    let Some(cache) = buf.caches().get(doc.source_channel(channel)) else { return Ok(Response::new(Vec::new())) };
    let len = doc.len_samples();
    let columns = columns.min(16384);
    let mut out = Vec::with_capacity(columns * 8);
    for i in 0..columns {
        let s = (start + i as f64 * frames_per_column).floor();
        let e = (start + (i + 1) as f64 * frames_per_column).floor();
        let (min, max) = if s < 0.0 || s as usize >= len {
            (f32::NAN, f32::NAN)
        } else {
            let s = s as usize;
            let e = (e as usize).max(s + 1).min(len);
            cache.min_max(doc.sample_source(channel), s, e)
        };
        out.extend_from_slice(&min.to_le_bytes());
        out.extend_from_slice(&max.to_le_bytes());
    }
    Ok(Response::new(out))
}

/// Raw samples of `channel` from `start`, at most `count` of them, for sample-level zoom.
#[tauri::command]
fn samples(buffer: BufferId, channel: usize, start: usize, count: usize, state: tauri::State<'_, AppState>) -> Result<Response, String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
    if channel >= doc.channel_count() {
        return Err("channel out of range".into());
    }
    let len = doc.len_samples();
    let start = start.min(len);
    let end = start.saturating_add(count.min(65536)).min(len);
    let mut out = Vec::with_capacity((end - start) * 4);
    if doc.is_streaming() {
        doc.sample_source(channel).with_slice(start, end, |vals| {
            for v in vals {
                out.extend_from_slice(&v.to_le_bytes());
            }
        });
    } else {
        for v in &doc.channels[channel][start..end] {
            out.extend_from_slice(&v.to_le_bytes());
        }
    }
    Ok(Response::new(out))
}

/// Starts playback of `buffer` at `from`, stopping at `end` when given (a selection). Any other
/// buffer that is playing stops.
#[tauri::command]
fn play(buffer: BufferId, from: usize, end: Option<usize>, looped: Option<(usize, usize)>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let (channels, rate, peaks, stream) = {
        let store = state.engine.buffers();
        let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
        let doc = buf.doc();
        let stream = doc.stream.clone();
        // Each channel's peak, for the stereo fold's gains (tui-wave's monitoring fold).
        let peaks: Vec<f32> = (0..doc.channel_count()).map(|c| buf.caches().get(doc.source_channel(c)).map_or(0.0, |w| w.peak())).collect();
        (doc.channels.clone(), doc.sample_rate, peaks, stream)
    };
    if let Some(e) = state.audition.lock().unwrap().take() {
        e.pause();
    }
    let mut players = state.players.lock().unwrap();
    for (id, p) in players.iter() {
        if *id != buffer {
            if let Some(p) = p {
                p.pause();
            }
        }
    }
    // A streamed file plays off disk (tui-wave's streamed engine); others from memory.
    let player = players.entry(buffer).or_insert_with(|| match &stream {
        Some(s) => AudioEngine::try_new_streamed(s.clone(), rate),
        None => AudioEngine::try_new_lazy(rate),
    });
    let player = player.as_ref().ok_or("no audio output device")?;
    // Three or more channels fold to stereo at 1/√(live channels) a side, as tui-wave does; shinui
    // never set these gains, so a many-channel file played as a raw sum into the limiter.
    player.set_fold(shinui_core::model::dsp::Fold::from_peaks(&peaks));
    if stream.is_none() {
        player.load_if_needed(&channels);
    }
    match (looped, end) {
        // The dry side of a preview's A/B: the selection, looped.
        (Some((start, stop)), _) => player.play_looped(from, start, stop),
        (None, Some(end)) => player.play_bounded(from, end),
        (None, None) => player.play(from),
    }
    Ok(())
}

/// Halts playback where it is. Used for both Pause and Stop; what happens to the playhead
/// afterwards is the frontend's decision.
#[tauri::command]
fn halt(buffer: BufferId, state: tauri::State<'_, AppState>) {
    if let Some(Some(p)) = state.players.lock().unwrap().get(&buffer) {
        p.pause();
    }
}

/// Where playback is, polled by the frontend once per animation frame while playing.
#[tauri::command]
fn transport(buffer: BufferId, state: tauri::State<'_, AppState>) -> Transport {
    let len = state.engine.buffers().get(buffer).map_or(0, |b| b.doc().len_samples());
    let players = state.players.lock().unwrap();
    let Some(Some(player)) = players.get(&buffer) else { return Transport { playing: false, position: 0 } };
    let playing = player.playing.load(Ordering::Relaxed);
    let position = player.position.load(Ordering::Relaxed).min(len.saturating_sub(1));
    if !playing {
        // Drops the player's copy of the audio once playback has really ended.
        player.release_if_finished();
    }
    Transport { playing, position }
}

/// The bundled Scala scales: (value, name shown), in drop-down order.
#[tauri::command]
fn scala_bundled() -> Vec<(String, String)> {
    shinui_core::model::scala::BUNDLED
        .iter()
        .map(|(file, name, _)| (format!("{}{file}", shinui_core::model::scala::BUNDLED_PREFIX), name.to_string()))
        .collect()
}

/// Which of these files still exist (loaded Scala scales drop off when theirs is gone).
#[tauri::command]
fn files_exist(paths: Vec<String>) -> Vec<bool> {
    paths.iter().map(|p| std::path::Path::new(p).is_file()).collect()
}

// ---- Stochastic Composer, native (decided 2026-12-11) ----------------------------------------

#[derive(serde::Serialize)]
struct ScItem {
    name: String,
    seconds: f64,
}

#[derive(serde::Serialize)]
struct ScState {
    folder: String,
    count: usize,
    skipped: Vec<(String, String)>,
    against: bool,
    candidate: Option<ScItem>,
    accepted: Vec<ScItem>,
    total_seconds: f64,
}

fn sc_state_of(s: &shinui_core::model::stochastic::Session) -> ScState {
    let item = |i: usize| ScItem { name: s.corpus.clips[i].name.clone(), seconds: s.corpus.clips[i].seconds() };
    ScState {
        folder: s.corpus.folder.to_string_lossy().into_owned(),
        count: s.corpus.clips.len(),
        skipped: s.corpus.skipped.clone(),
        against: s.against(),
        candidate: s.candidate.map(item),
        accepted: s.accepted.iter().map(|&i| item(i)).collect(),
        total_seconds: s.total_seconds(),
    }
}

/// The session, if one is running.
#[tauri::command]
fn sc_state(state: tauri::State<'_, AppState>) -> Option<ScState> {
    state.stochastic.lock().unwrap().as_ref().map(sc_state_of)
}

/// Starts a session on `folder`; `against`: the file whose selection (or whole file) is the
/// existing voice. The first proposal is drawn at once.
#[tauri::command]
async fn sc_start(folder: String, seed: u64, gap_ms: f64, fade_ms: f64, against: Option<BufferId>, state: tauri::State<'_, AppState>) -> Result<ScState, String> {
    let reference = match against {
        Some(b) => {
            let store = state.engine.buffers();
            let doc = store.get(b).ok_or("that file is no longer open")?.doc();
            not_streamed(doc)?;
            let r = selected_range(doc).unwrap_or(0..doc.len_samples());
            Some((doc.channels.iter().map(|c| c[r.start.min(c.len())..r.end.min(c.len())].to_vec()).collect(), doc.sample_rate))
        }
        None => None,
    };
    let dir = PathBuf::from(&folder);
    let corpus = tauri::async_runtime::spawn_blocking(move || shinui_core::model::stochastic::scan(&dir))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if corpus.clips.is_empty() {
        return Err("No readable recordings in that folder (WAV, FLAC or AIFF).".into());
    }
    let mut s = shinui_core::model::stochastic::Session::new(corpus, seed, reference);
    s.gap_ms = gap_ms;
    s.fade_ms = fade_ms;
    s.propose();
    let out = sc_state_of(&s);
    *state.stochastic.lock().unwrap() = Some(s);
    Ok(out)
}

/// Accept / Reject / Undo last.
#[tauri::command]
fn sc_step(action: String, state: tauri::State<'_, AppState>) -> Result<ScState, String> {
    let mut guard = state.stochastic.lock().unwrap();
    let s = guard.as_mut().ok_or("no session")?;
    match action.as_str() {
        "accept" => s.accept(),
        "reject" => s.reject(),
        "undo" => s.undo(),
        _ => return Err("unknown action".into()),
    }
    Ok(sc_state_of(s))
}

#[tauri::command]
fn sc_settings(gap_ms: f64, fade_ms: f64, state: tauri::State<'_, AppState>) -> Option<ScState> {
    let mut guard = state.stochastic.lock().unwrap();
    let s = guard.as_mut()?;
    s.gap_ms = gap_ms;
    s.fade_ms = fade_ms;
    Some(sc_state_of(s))
}

/// Plays an audition: "candidate", "local", "global" or "composition".
#[tauri::command]
fn sc_audition(kind: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    use shinui_core::model::stochastic::Audition;
    let kind = match kind.as_str() {
        "candidate" => Audition::Candidate,
        "local" => Audition::Local,
        "global" => Audition::Global,
        "composition" => Audition::Composition,
        _ => return Err("unknown audition".into()),
    };
    let (audio, rate) = {
        let guard = state.stochastic.lock().unwrap();
        let s = guard.as_ref().ok_or("no session")?;
        (s.audition(kind).map_err(|e| e.to_string())?, s.rate)
    };
    if audio.first().is_none_or(Vec::is_empty) {
        return Ok(());
    }
    let path = cache_root().with_file_name("stochastic-audition.wav");
    let doc = shinui_core::model::document::Document { channels: audio.into(), sample_rate: rate, bits_per_sample: 32, ..Default::default() };
    shinui_core::model::io::save_wav(&doc, &path).map_err(|e| e.to_string())?;
    audition_play(path.to_string_lossy().into_owned(), state)
}

/// Finish: the composition (new voice only) as a new file `Stochastic_Composition_<name>`; the
/// session ends.
#[tauri::command]
fn sc_finish(name: String, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let (audio, rate) = {
        let guard = state.stochastic.lock().unwrap();
        let s = guard.as_ref().ok_or("no session")?;
        if s.accepted.is_empty() {
            return Err("Accept at least one recording first.".into());
        }
        (s.composition().map_err(|e| e.to_string())?, s.rate)
    };
    let mut store = state.engine.buffers();
    let base = format!("Stochastic_Composition_{}", if name.trim().is_empty() { "New_Voice" } else { name.trim() });
    let names: Vec<String> = store.iter().map(|b| b.display_name()).collect();
    let mut full = base.clone();
    let mut n = 2;
    while names.contains(&full) {
        full = format!("{base}_{n}");
        n += 1;
    }
    let new = shinui_core::model::document::Document { channels: audio.into(), sample_rate: rate, dirty: true, ..Default::default() };
    let id = store.insert_with_history(new, history_for(&state.config));
    let buf = store.get_mut(id).ok_or("buffer vanished")?;
    buf.set_name(full);
    let out = info(buf, true);
    drop(store);
    *state.stochastic.lock().unwrap() = None;
    Ok(out)
}

/// "New session": ends the session without a result.
#[tauri::command]
fn sc_clear(state: tauri::State<'_, AppState>) {
    *state.stochastic.lock().unwrap() = None;
}

/// Saves a cached result's side file (a script's MusicXML score) to `path`.
#[tauri::command]
fn save_result_side_file(key: String, path: String, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let k = CacheKey::parse(&key).ok_or("bad result key")?;
    let out = state.engine.result(k).ok_or("that result is no longer cached")?;
    let bytes = out.side.sidecar.clone().ok_or("this render made no score")?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

/// "Open in Praat" (decided 2026-12-10): runs an interactive script in a new Praat window with
/// the selection (whole file without one) as its Sound, or none. Its files go into a folder of
/// their own under the cache; folders older than a day are removed first.
#[tauri::command]
fn open_in_praat(key: String, values: Vec<ParamValue>, buffer: Option<BufferId>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let def = state.engine.catalog().process(&key).ok_or("unknown process")?.clone();
    let audiotools = state.config.praat_audiotools_path();
    shinui_core::praat::validate_audiotools_dir(&audiotools).map_err(|e| e.to_string())?;
    let interpreter = shinui_core::praat::runner::python_venv_interpreter(&shinui_core::praat::runner::state_dir());
    let planned = shinui_core::model::praat::plan_praat_job_with(&def, &values, &audiotools, interpreter.as_deref(), 1).map_err(|e| format!("{e:?}"))?;
    let (mut without, mut with) = planned.gui_driver.clone().ok_or("this process doesn't open in Praat")?;
    let root = cache_root().with_file_name("praat-open");
    if let Ok(entries) = std::fs::read_dir(&root) {
        for e in entries.flatten() {
            let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() > 86_400);
            if old {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let dir = root.join(format!("{stamp}"));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let sound = match buffer {
        Some(b) => {
            let store = state.engine.buffers();
            let doc = store.get(b).ok_or("that file is no longer open")?.doc();
            not_streamed(doc)?;
            let range = selected_range(doc).unwrap_or(0..doc.len_samples());
            let channels: Vec<Vec<f32>> = doc.channels.iter().map(|c| c[range.start.min(c.len())..range.end.min(c.len())].to_vec()).collect();
            let part = shinui_core::model::document::Document { channels: channels.into(), sample_rate: doc.sample_rate, bits_per_sample: 32, ..Default::default() };
            let path = dir.join("input.wav");
            shinui_core::model::io::save_wav(&part, &path).map_err(|e| e.to_string())?;
            Some(path)
        }
        None => None,
    };
    // A py/ script runs a copy that uses shinui's Python venv, like a normal run (its helper is
    // still found next to the original: `defaultDirectory$` points there). A script that reads
    // `temporaryDirectory$` runs a copy too, pointed at `tmp` in this folder, so its work files
    // go with the folder instead of into `~` (user, 2026-12-17).
    if planned.python_rewrite.is_some() || planned.pin_temporary_directory {
        use shinui_core::model::praat::python;
        let original = &planned.script_path;
        let source = std::fs::read_to_string(original).map_err(|e| e.to_string())?;
        let original_dir = original.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        let mut rewritten = match &planned.python_rewrite {
            Some(rewrite) => python::rewrite_for_venv(&source, &rewrite.interpreter, &original_dir).0,
            None => python::rewrite_default_directory(&source, &original_dir).0,
        };
        if planned.pin_temporary_directory {
            let tmp = dir.join("tmp");
            std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
            rewritten = python::rewrite_temporary_directory(&rewritten, &tmp.to_string_lossy()).0;
        }
        let copy = dir.join("script.praat");
        std::fs::write(&copy, rewritten).map_err(|e| e.to_string())?;
        let from = shinui_core::model::praat::driver::praat_string_literal(&original.to_string_lossy());
        let to = shinui_core::model::praat::driver::praat_string_literal(&copy.to_string_lossy());
        without = without.replace(&from, &to);
        with = with.replace(&from, &to);
    }
    let driver = dir.join("open.praat");
    std::fs::write(&driver, if sound.is_some() { with } else { without }).map_err(|e| e.to_string())?;
    let bin = shinui_core::praat::runner::praat_bin_for(&state.config.praat_bin);
    let mut cmd = std::process::Command::new(bin);
    cmd.arg("--new-send").arg(&driver);
    if let Some(p) = &sound {
        cmd.arg(p);
    }
    // Waited for on a thread of its own: an unreaped Praat stays a zombie, its pid.txt then
    // names a "running" Praat, and the next --new-send fails with "Cannot send message".
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

fn cache_root() -> PathBuf {
    let base = std::env::var("XDG_CACHE_HOME")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".cache"));
    base.join("shinui").join("nodes")
}

fn build_engine(config: &Config) -> Engine {
    let (catalog, warnings) = CdpCatalog::load(Some(&CdpCatalog::user_dir()));
    for w in warnings {
        eprintln!("catalog: {w}");
    }
    let exec = ExecConfig {
        cdp_dir: PathBuf::from(&config.cdp_dir),
        praat_bin: config.praat_bin.clone(),
        audiotools_dir: config.praat_audiotools_path(),
        praat_state_dir: shinui_core::praat::runner::state_dir(),
    };
    let (cdp_identity, praat_identity) = program_identities(&exec);
    let engine_config = EngineConfig {
        cache_root: Some(cache_root()),
        disk_limit: u64::from(config.result_cache_gb.max(1)) * 1024 * 1024 * 1024,
        memory_limit: DEFAULT_MEMORY_LIMIT,
        slots: default_slots(),
        cdp_identity,
        praat_identity,
    };
    Engine::new(engine_config, Arc::new(catalog), Arc::new(RealExecutor { config: exec }))
}

/// Forwards the engine events the webview needs.
fn forward_events(app: tauri::AppHandle, engine: &Engine) {
    let events = engine.events().clone();
    std::thread::Builder::new()
        .name("shinui-events".into())
        .spawn(move || {
            for ev in events {
                if let Some(ui) = ui_event(ev) {
                    let _ = app.emit("engine", ui);
                }
            }
        })
        .expect("spawn event thread");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = Config::load();
    let engine = Arc::new(build_engine(&config));
    let for_setup = Arc::clone(&engine);
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // Windows open maximized the first time, then at the size and place they last had.
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .manage(AppState { engine, players: Mutex::new(HashMap::new()), preview: Mutex::new(None), config, clipboard: Mutex::new(Default::default()), streams: Mutex::new(HashMap::new()), audition: Mutex::new(None), stochastic: Mutex::new(None), data: data::DataState::default(), recorder: Mutex::new(Default::default()) })
        .setup(move |app| {
            forward_events(app.handle().clone(), &for_setup);
            theme::watch(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            theme::theme_files,
            update::update_info,
            update::update_check,
            update::update_run,
            theme::theme_saved,
            theme::theme_save,
            test_dialogs,
            praat_pick_dir,
            praat_audio_devices,
            open_file,
            detect_pitch,
            result_picture,
            list_buffers,
            buffer_info,
            close_buffer,
            undo,
            redo,
            set_selection,
            peaks,
            samples,
            play,
            halt,
            transport,
            list_processes,
            process_groups,
            process_headings,
            favourites,
            set_favourite,
            recent_processes,
            record_recent,
            recent_files,
            clear_recent_files,
            process_def,
            process_form,
            user_presets,
            save_user_preset,
            delete_user_preset,
            rename_user_preset,
            apply_process,
            cancel_job,
            decide,
            play_result,
            stop_result,
            result_transport,
            patch::graph_check,
            patch::render_patch,
            patch::node_process_def,
            patch::cache_usage,
            patch::clear_cache,
            patch::forget_result,
            patch::result_bytes,
            patch::result_peaks,
            patch::read_patch_file,
            patch::write_patch_file,
            patch::node_form,
            patch::list_tui_chains,
            patch::import_tui_chain,
            patch::preset_to_node,
            patch::preset_from_node,
            patch::result_seconds,
            open_result,
            patch::list_patch_presets,
            patch::read_patch_preset,
            patch::write_patch_preset,
            patch::rename_patch_preset,
            patch::delete_patch_preset,
            open_devtools,
            save_buffer,
            clipboard_info,
            edit_copy,
            edit_remove,
            edit_paste,
            new_file_from,
            apply_builtin,
            builtin_info,
            snap_range,
            markers,
            marker_edit,
            markers_at_transients,
            rising_edge,
            export_blocker,
            export_file,
            export_regions_plan,
            export_regions,
            export_channels_start,
            export_channels_plan,
            export_channels,
            settings_get,
            settings_check,
            settings_save,
            settings_reset,
            restart_app,
            open_folder,
            cancel_stream,
            list_dir,
            rename_path,
            rename_buffer,
            trash_path,
            reveal_path,
            reload_buffer,
            audition_play,
            audition_stop,
            data::data_list,
            data::data_extract,
            data::data_freeze_snapshot,
            data::curve_points,
            data::curve_edit,
            data::curve_undo,
            data::curve_transforms,
            data::curve_transform,
            data::curve_save,
            data::curve_load,
            data::data_rename,
            data::data_close,
            data::formant_view,
            patch::result_data,
            recording::recorder_inputs,
            recording::recorder_arm,
            recording::recorder_disarm,
            recording::recorder_start,
            recording::recorder_control,
            recording::recorder_status,
            recording::recorder_decide,
            recording::recorder_leftovers,
            recording::recorder_recover,
            head_tail_marks,
            head_tail_edit,
            result_page_count,
            result_page,
            export_pages,
            result_findings,
            add_result_markers,
            open_in_praat,
            save_result_side_file,
            scala_bundled,
            files_exist,
            sc_state,
            sc_start,
            sc_step,
            sc_settings,
            sc_audition,
            sc_finish,
            sc_clear
        ])
        .run(tauri::generate_context!())
        .expect("error while running shinui");
}



#[cfg(test)]
mod tests {
    use super::moved_path;
    use std::path::Path;

    #[test]
    fn a_renamed_file_keeps_no_trailing_separator() {
        assert_eq!(moved_path(Path::new("/a/x.wav"), Path::new("/a/x.wav"), Path::new("/a/y.wav")).unwrap(), Path::new("/a/y.wav"));
        assert_eq!(moved_path(Path::new("/a/x.wav"), Path::new("/a/x.wav"), Path::new("/a/y.wav")).unwrap().to_string_lossy(), "/a/y.wav");
    }

    #[test]
    fn files_inside_a_renamed_folder_follow_it() {
        assert_eq!(moved_path(Path::new("/a/d/x.wav"), Path::new("/a/d"), Path::new("/a/e")).unwrap(), Path::new("/a/e/x.wav"));
        assert_eq!(moved_path(Path::new("/a/dd/x.wav"), Path::new("/a/d"), Path::new("/a/e")), None);
    }
}
