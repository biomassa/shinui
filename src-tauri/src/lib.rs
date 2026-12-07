//! The Tauri side of shinui: commands the webview calls, over the `shinui-core` model.
//!
//! Sample data never travels as JSON. The waveform commands answer with raw little-endian
//! `f32` bytes (`tauri::ipc::Response`), which the frontend reads as an `ArrayBuffer`, and they
//! only ever return one value pair per screen column, so the cost is bounded by the window
//! width, not by the file length.

use std::sync::Mutex;
use std::sync::atomic::Ordering;

use serde::Serialize;
use shinui_core::audio::engine::AudioEngine;
use shinui_core::config::Config;
use shinui_core::model::document::Document;
use shinui_core::model::waveform_cache::WaveformCache;
use tauri::ipc::Response;

/// The open file. One document for now; multiple buffers come with a later milestone.
struct Loaded {
    doc: Document,
    caches: Vec<WaveformCache>,
    /// `None` when no output device is available: viewing must still work.
    engine: Option<AudioEngine>,
}

#[derive(Default)]
struct AppState {
    loaded: Mutex<Option<Loaded>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FileInfo {
    name: String,
    path: String,
    channels: usize,
    sample_rate: u32,
    bits_per_sample: u16,
    frames: usize,
    /// Peak absolute sample value per channel, for the overview's vertical scale.
    peaks: Vec<f32>,
    playback_available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Transport {
    playing: bool,
    position: usize,
}

const MIB: u64 = 1024 * 1024;

/// Opens `path` into memory. A WAV whose in-memory size exceeds `max_resident_mb` is refused
/// until disk-streamed files are wired into the GUI (the core already supports them).
#[tauri::command]
fn open_file(path: String, state: tauri::State<'_, AppState>) -> Result<FileInfo, String> {
    let p = std::path::Path::new(&path);
    let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone());

    let is_wav = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav"));
    if is_wav {
        let config = Config::load();
        let budget = config.max_resident_mb.saturating_mul(MIB);
        if let Ok(info) = shinui_core::model::wavread::probe(p) {
            if info.resident_bytes() > budget {
                return Err(format!("files over {} aren't supported yet", format_budget(config.max_resident_mb)));
            }
        }
    }

    let doc = shinui_core::model::io::load_audio(p).map_err(|e| e.to_string())?;
    let caches = WaveformCache::build_all(&doc.channels[..]);
    let engine = AudioEngine::try_new_lazy(doc.sample_rate);
    let info = FileInfo {
        name,
        path: path.clone(),
        channels: doc.channel_count(),
        sample_rate: doc.sample_rate,
        bits_per_sample: doc.bits_per_sample,
        frames: doc.len_samples(),
        peaks: caches.iter().map(|c| c.peak()).collect(),
        playback_available: engine.is_some(),
    };
    *state.loaded.lock().unwrap() = Some(Loaded { doc, caches, engine });
    Ok(info)
}

/// `4096` MB reads as "4 GB"; a budget that is not a whole number of GB stays in MB.
fn format_budget(mb: u64) -> String {
    if mb >= 1024 && mb % 1024 == 0 { format!("{} GB", mb / 1024) } else { format!("{mb} MB") }
}

/// Min/max pairs for `columns` screen columns of `channel`, starting at frame `start` and
/// covering `frames_per_column` frames each. Columns past the end of the file are NaN.
#[tauri::command]
fn peaks(
    channel: usize,
    start: f64,
    frames_per_column: f64,
    columns: usize,
    state: tauri::State<'_, AppState>,
) -> Result<Response, String> {
    let guard = state.loaded.lock().unwrap();
    let loaded = guard.as_ref().ok_or("no file open")?;
    let doc = &loaded.doc;
    if channel >= doc.channel_count() {
        return Err("channel out of range".into());
    }
    let cache = &loaded.caches[doc.source_channel(channel)];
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
fn samples(channel: usize, start: usize, count: usize, state: tauri::State<'_, AppState>) -> Result<Response, String> {
    let guard = state.loaded.lock().unwrap();
    let loaded = guard.as_ref().ok_or("no file open")?;
    let doc = &loaded.doc;
    if channel >= doc.channel_count() {
        return Err("channel out of range".into());
    }
    let len = doc.len_samples();
    let start = start.min(len);
    let end = start.saturating_add(count.min(65536)).min(len);
    let data = &doc.channels[channel][start..end];
    let mut out = Vec::with_capacity(data.len() * 4);
    for v in data {
        out.extend_from_slice(&v.to_le_bytes());
    }
    Ok(Response::new(out))
}

/// Starts playback at `from`, stopping at `end` when given (a selection).
#[tauri::command]
fn play(from: usize, end: Option<usize>, state: tauri::State<'_, AppState>) -> Result<(), String> {
    let guard = state.loaded.lock().unwrap();
    let loaded = guard.as_ref().ok_or("no file open")?;
    let engine = loaded.engine.as_ref().ok_or("no audio output device")?;
    engine.load_if_needed(&loaded.doc.channels);
    match end {
        Some(end) => engine.play_bounded(from, end),
        None => engine.play(from),
    }
    Ok(())
}

/// Halts playback where it is. Used for both Pause and Stop; what happens to the playhead
/// afterwards is the frontend's decision.
#[tauri::command]
fn halt(state: tauri::State<'_, AppState>) {
    if let Some(engine) = state.loaded.lock().unwrap().as_ref().and_then(|l| l.engine.as_ref()) {
        engine.pause();
    }
}

/// Where playback is, polled by the frontend once per animation frame while playing.
#[tauri::command]
fn transport(state: tauri::State<'_, AppState>) -> Transport {
    let guard = state.loaded.lock().unwrap();
    let Some(loaded) = guard.as_ref() else { return Transport { playing: false, position: 0 } };
    let Some(engine) = loaded.engine.as_ref() else { return Transport { playing: false, position: 0 } };
    let playing = engine.playing.load(Ordering::Relaxed);
    let position = engine.position.load(Ordering::Relaxed).min(loaded.doc.len_samples().saturating_sub(1));
    if !playing {
        // Drops the engine's copy of the audio once playback has really ended.
        engine.release_if_finished();
    }
    Transport { playing, position }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![open_file, peaks, samples, play, halt, transport])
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
