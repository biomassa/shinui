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

use serde::Serialize;
use shinui_core::audio::engine::AudioEngine;
use shinui_core::config::Config;
use shinui_core::engine::cache::{DEFAULT_DISK_LIMIT, DEFAULT_MEMORY_LIMIT};
use shinui_core::engine::exec::{program_identities, ExecConfig, RealExecutor};
use shinui_core::engine::pool::default_slots;
use shinui_core::engine::{Buffer, BufferId, Engine, EngineConfig, EngineEvent};
use shinui_core::model::cdp::CdpCatalog;
use shinui_core::model::history::History;
use shinui_core::model::selection::Selection;
use tauri::ipc::Response;
use tauri::Emitter;

struct AppState {
    engine: Arc<Engine>,
    /// Playback engines, one per buffer that has been played. `None` when no output device is
    /// available: viewing must still work.
    players: Mutex<HashMap<BufferId, Option<AudioEngine>>>,
    config: Config,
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
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transport {
    playing: bool,
    position: usize,
}

/// Buffer events for the webview. Job events are added with the jobs list (M2).
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum UiEvent {
    #[serde(rename_all = "camelCase")]
    BufferOpened { buffer: BufferId },
    #[serde(rename_all = "camelCase")]
    BufferChanged { buffer: BufferId, generation: u64 },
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
fn open_file(path: String, state: tauri::State<'_, AppState>) -> Result<BufferInfo, String> {
    let p = std::path::Path::new(&path);
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) {
        let budget = state.config.max_resident_mb.saturating_mul(MIB);
        if let Ok(probe) = shinui_core::model::wavread::probe(p) {
            if probe.resident_bytes() > budget {
                return Err(format!("files over {} aren't supported yet", format_budget(state.config.max_resident_mb)));
            }
        }
    }
    let doc = shinui_core::model::io::load_audio(p).map_err(|e| e.to_string())?;
    let mut store = state.engine.buffers();
    let id = store.insert_with_history(doc, history_for(&state.config));
    let buf = store.get(id).ok_or("buffer vanished")?;
    Ok(info(buf, true))
}

/// `4096` MB reads as "4 GB"; a budget that is not a whole number of GB stays in MB.
fn format_budget(mb: u64) -> String {
    if mb >= 1024 && mb % 1024 == 0 { format!("{} GB", mb / 1024) } else { format!("{mb} MB") }
}

/// Every open buffer, in open order.
#[tauri::command]
fn list_buffers(state: tauri::State<'_, AppState>) -> Vec<BufferInfo> {
    let ids: Vec<BufferId> = state.engine.buffers().ids();
    let available: Vec<bool> = ids.iter().map(|&id| playback_available(&state, id)).collect();
    let store = state.engine.buffers();
    ids.iter().zip(available).filter_map(|(&id, a)| store.get(id).map(|b| info(b, a))).collect()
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
    let cache = &buf.caches()[doc.source_channel(channel)];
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
    for v in &doc.channels[channel][start..end] {
        out.extend_from_slice(&v.to_le_bytes());
    }
    Ok(Response::new(out))
}

/// Starts playback of `buffer` at `from`, stopping at `end` when given (a selection). Any other
/// buffer that is playing stops.
#[tauri::command]
fn play(buffer: BufferId, from: usize, end: Option<usize>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let (channels, rate) = {
        let store = state.engine.buffers();
        let doc = store.get(buffer).ok_or("that buffer is no longer open")?.doc();
        (doc.channels.clone(), doc.sample_rate)
    };
    let mut players = state.players.lock().unwrap();
    for (id, p) in players.iter() {
        if *id != buffer {
            if let Some(p) = p {
                p.pause();
            }
        }
    }
    let player = players.entry(buffer).or_insert_with(|| AudioEngine::try_new_lazy(rate));
    let player = player.as_ref().ok_or("no audio output device")?;
    player.load_if_needed(&channels);
    match end {
        Some(end) => player.play_bounded(from, end),
        None => player.play(from),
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
        disk_limit: DEFAULT_DISK_LIMIT,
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
                let ui = match ev {
                    EngineEvent::BufferOpened { buffer } => UiEvent::BufferOpened { buffer },
                    EngineEvent::BufferChanged { buffer, generation } => UiEvent::BufferChanged { buffer, generation },
                    _ => continue,
                };
                let _ = app.emit("engine", ui);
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
        .manage(AppState { engine, players: Mutex::new(HashMap::new()), config })
        .setup(move |app| {
            forward_events(app.handle().clone(), &for_setup);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_file,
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
            transport
        ])
        .run(tauri::generate_context!())
        .expect("error while running shinui");
}

#[cfg(test)]
mod tests {
    use super::format_budget;

    #[test]
    fn budget_reads_in_gb_when_whole() {
        assert_eq!(format_budget(4096), "4 GB");
        assert_eq!(format_budget(1500), "1500 MB");
    }
}
