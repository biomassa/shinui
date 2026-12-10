//! The recorder's commands (PLAN.md M1′ N, decided 2026-12-10).
//!
//! An armed `Recorder` lives in [`RecState`]. A take ends on its capture thread, which calls
//! [`deliver`]: the take opens as a new buffer, or goes into the buffer fixed at Start. If that
//! buffer was edited or closed meanwhile, the take waits in `pending` for the user's answer.
//!
//! **Lock rule:** never drop a `Recorder` while holding the `RecState` lock. Dropping joins the
//! capture thread, and that thread takes the lock to deliver a running take.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use shinui_core::audio::recorder::{self, ArmSettings, InputDevice, MonoSource, RecorderEvent, Recorder, Status, StopReason, Take};
use shinui_core::engine::BufferId;
use shinui_core::model::document::{Document, Marker};
use tauri::{Emitter, Manager};

use super::{history_for, info, selected_range, AppState, BufferInfo};

#[derive(Default)]
pub struct RecState {
    rec: Option<Recorder>,
    target: Option<Target>,
    pending: Option<Pending>,
    /// "Take N" counts up within the session.
    next_take: usize,
    /// The file of the running take: never offered as a leftover.
    active_path: Option<PathBuf>,
}

enum Target {
    New { name: String },
    Into { buffer: BufferId, name: String, range: std::ops::Range<usize>, generation: u64 },
}

struct Pending {
    take: Take,
    name: String,
}

/// What the webview hears about a finished take.
#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum RecUi {
    #[serde(rename_all = "camelCase")]
    Delivered { buffer: BufferId, new_buffer: bool, start: usize, end: usize, reason: StopReason, seconds: f64 },
    /// The target buffer was edited (`closed` false) or closed while recording.
    #[serde(rename_all = "camelCase")]
    Decision { buffer_name: String, closed: bool, reason: StopReason, seconds: f64 },
    Failed { message: String },
    InputLost,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StartTarget {
    New,
    Insert { buffer: BufferId },
    Replace { buffer: BufferId },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Armed {
    rate: u32,
    input_channels: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leftover {
    path: String,
    seconds: f64,
}

#[tauri::command]
pub fn recorder_inputs() -> Vec<InputDevice> {
    recorder::list_inputs()
}

#[tauri::command]
pub fn recorder_arm(
    device: String,
    rate: u32,
    channels: usize,
    mono_source: MonoSource,
    monitor: bool,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<Armed, String> {
    let old = state.recorder.lock().unwrap().rec.take();
    drop(old);
    let handle = app.clone();
    let rec = Recorder::arm(ArmSettings { device, rate, channels, mono_source, monitor }, move |ev| on_event(&handle, ev))?;
    let armed = Armed { rate: rec.rate, input_channels: rec.input_channels };
    state.recorder.lock().unwrap().rec = Some(rec);
    Ok(armed)
}

#[tauri::command]
pub fn recorder_disarm(state: tauri::State<'_, AppState>) {
    let old = state.recorder.lock().unwrap().rec.take();
    drop(old);
}

/// Starts a take. Returns what the status line names: the take ("Take 3") or the target buffer.
#[tauri::command]
pub fn recorder_start(target: StartTarget, count_in: u32, stop_after: Option<f64>, state: tauri::State<'_, AppState>) -> Result<String, String> {
    let mut rs = state.recorder.lock().unwrap();
    let rate = {
        let rec = rs.rec.as_ref().ok_or("the input is not armed")?;
        if rec.is_taking() {
            return Err("a take is already recording".into());
        }
        rec.rate
    };
    let (t, label) = match target {
        StartTarget::New => {
            let store = state.engine.buffers();
            let names: Vec<String> = store.iter().map(|b| b.display_name()).collect();
            let mut n = rs.next_take.max(1);
            while names.contains(&format!("Take {n}")) {
                n += 1;
            }
            rs.next_take = n + 1;
            let name = format!("Take {n}");
            (Target::New { name: name.clone() }, name)
        }
        StartTarget::Insert { buffer } | StartTarget::Replace { buffer } => {
            let replace = matches!(target, StartTarget::Replace { .. });
            let store = state.engine.buffers();
            let buf = store.get(buffer).ok_or("that buffer is no longer open")?;
            let doc = buf.doc();
            if doc.sample_rate != rate {
                return Err("the input is armed at another rate than the buffer".into());
            }
            let range = if replace {
                selected_range(doc).ok_or("No selection")?
            } else {
                let c = doc.cursor.min(doc.len_samples());
                c..c
            };
            (Target::Into { buffer, name: buf.display_name(), range, generation: buf.generation() }, buf.display_name())
        }
    };
    let stop_frames = stop_after.filter(|s| *s > 0.0).map(|s| (s * rate as f64).round() as u64);
    let path = recorder::new_take_path();
    rs.rec.as_ref().ok_or("the input is not armed")?.start(path.clone(), count_in.min(5), stop_frames);
    rs.target = Some(t);
    rs.active_path = Some(path);
    Ok(label)
}

#[tauri::command]
pub fn recorder_control(action: String, on: Option<bool>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let rs = state.recorder.lock().unwrap();
    let rec = rs.rec.as_ref().ok_or("the input is not armed")?;
    match action.as_str() {
        "pause" => rec.pause(),
        "resume" => rec.resume(),
        "stop" => rec.stop(),
        "marker" => rec.marker(),
        "discard" => rec.discard(),
        "monitor" => rec.set_monitor(on.unwrap_or(false)),
        _ => return Err(format!("unknown recorder action {action}")),
    }
    Ok(())
}

#[tauri::command]
pub fn recorder_status(state: tauri::State<'_, AppState>) -> Option<Status> {
    state.recorder.lock().unwrap().rec.as_ref().map(Recorder::status)
}

/// The answer to a `Decision`: open the take as a new buffer, or discard it.
#[tauri::command]
pub fn recorder_decide(keep: bool, state: tauri::State<'_, AppState>) -> Result<Option<BufferInfo>, String> {
    let Some(p) = state.recorder.lock().unwrap().pending.take() else { return Ok(None) };
    if !keep {
        let _ = std::fs::remove_file(&p.take.path);
        return Ok(None);
    }
    let id = open_as_new(&state, &p.take.path, &p.name, &p.take.markers)?;
    let store = state.engine.buffers();
    Ok(store.get(id).map(|b| info(b, true)))
}

#[tauri::command]
pub fn recorder_leftovers(state: tauri::State<'_, AppState>) -> Vec<Leftover> {
    let rs = state.recorder.lock().unwrap();
    let pending = rs.pending.as_ref().map(|p| p.take.path.clone());
    recorder::leftover_takes(rs.active_path.as_deref())
        .into_iter()
        .filter(|(p, _)| Some(p) != pending.as_ref())
        .collect::<Vec<_>>()
        .into_iter()
        .map(|(p, seconds)| Leftover { path: p.display().to_string(), seconds })
        .collect()
}

/// Opens (`open`) or deletes a leftover take.
#[tauri::command]
pub fn recorder_recover(path: String, open: bool, state: tauri::State<'_, AppState>) -> Result<Option<BufferInfo>, String> {
    let path = PathBuf::from(path);
    if path.parent() != Some(recorder::takes_dir().as_path()) {
        return Err("not a take".into());
    }
    if !open {
        let _ = std::fs::remove_file(&path);
        return Ok(None);
    }
    let name = {
        let mut rs = state.recorder.lock().unwrap();
        let store = state.engine.buffers();
        let names: Vec<String> = store.iter().map(|b| b.display_name()).collect();
        let mut n = rs.next_take.max(1);
        while names.contains(&format!("Take {n}")) {
            n += 1;
        }
        rs.next_take = n + 1;
        format!("Take {n}")
    };
    let id = open_as_new(&state, &path, &name, &[])?;
    let store = state.engine.buffers();
    Ok(store.get(id).map(|b| info(b, true)))
}

fn markers_of(take_markers: &[u64]) -> Vec<Marker> {
    take_markers
        .iter()
        .enumerate()
        .map(|(i, &m)| Marker { position: m as usize, label: format!("Marker {}", i + 1) })
        .collect()
}

/// Reads the take file into a new unsaved buffer, then deletes the file.
fn open_as_new(state: &AppState, path: &Path, name: &str, markers: &[u64]) -> Result<BufferId, String> {
    let (planes, rate) = recorder::read_take(path)?;
    let len = planes.first().map_or(0, Vec::len);
    let markers = markers_of(markers).into_iter().filter(|m| m.position <= len).collect();
    let doc = Document { channels: planes.into(), sample_rate: rate, dirty: true, markers, bits_per_sample: 32, ..Document::default() };
    let id = {
        let mut store = state.engine.buffers();
        let id = store.insert_with_history(doc, history_for(&state.config));
        if let Some(b) = store.get_mut(id) {
            b.set_name(name.to_string());
        }
        id
    };
    let _ = std::fs::remove_file(path);
    Ok(id)
}

fn on_event(app: &tauri::AppHandle, ev: RecorderEvent) {
    let ui = match ev {
        RecorderEvent::TakeDone(take) => deliver(app, take),
        RecorderEvent::TakeFailed(message) => {
            let state = app.state::<AppState>();
            let mut rs = state.recorder.lock().unwrap();
            rs.target = None;
            rs.active_path = None;
            RecUi::Failed { message }
        }
        RecorderEvent::InputLost => RecUi::InputLost,
    };
    let _ = app.emit("recorder", ui);
}

fn deliver(app: &tauri::AppHandle, take: Take) -> RecUi {
    let state = app.state::<AppState>();
    let target = {
        let mut rs = state.recorder.lock().unwrap();
        rs.active_path = None;
        rs.target.take()
    };
    let seconds = take.frames as f64 / take.rate.max(1) as f64;
    let reason = take.reason;
    let result = match target {
        None | Some(Target::New { .. }) => {
            let name = match target {
                Some(Target::New { name }) => name,
                _ => "Take".into(),
            };
            open_as_new(&state, &take.path, &name, &take.markers).map(|buffer| RecUi::Delivered {
                buffer,
                new_buffer: true,
                start: 0,
                end: take.frames as usize,
                reason,
                seconds,
            })
        }
        Some(Target::Into { buffer, name: target_name, range, generation }) => {
            let mut store = state.engine.buffers();
            match store.get_mut(buffer) {
                Some(buf) if buf.generation() == generation => match recorder::read_take(&take.path) {
                    Ok((mut planes, _)) => {
                        let len = planes.first().map_or(0, Vec::len);
                        // The take has the buffer's channel count (armed in its format); guard anyway.
                        planes.resize(buf.doc().channel_count(), vec![0.0; len]);
                        let markers = take.markers.iter().map(|&m| m as usize).collect();
                        let start = range.start;
                        buf.apply(shinui_core::commands::record::record_command(range, planes, markers));
                        drop(store);
                        let _ = std::fs::remove_file(&take.path);
                        Ok(RecUi::Delivered { buffer, new_buffer: false, start, end: start + len, reason, seconds })
                    }
                    Err(e) => Err(e),
                },
                other => {
                    let closed = other.is_none();
                    let buffer_name = other.map_or(target_name, |b| b.display_name());
                    drop(store);
                    let mut rs = state.recorder.lock().unwrap();
                    let n = {
                        let store = state.engine.buffers();
                        let names: Vec<String> = store.iter().map(|b| b.display_name()).collect();
                        let mut n = rs.next_take.max(1);
                        while names.contains(&format!("Take {n}")) {
                            n += 1;
                        }
                        n
                    };
                    rs.next_take = n + 1;
                    rs.pending = Some(Pending { take, name: format!("Take {n}") });
                    Ok(RecUi::Decision { buffer_name, closed, reason, seconds })
                }
            }
        }
    };
    result.unwrap_or_else(|message| RecUi::Failed { message })
}
