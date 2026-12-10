// Pitch curves and formant data in OPEN (M1′ L, decided 2026-12-10): listing, extraction
// through the engine (so jobs show and results land under their file), the curve editor's
// edits, undo and transforms, Load / Save Curve, rename and close, and the formant picture.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use shinui_core::cdp::JobPurpose;
use shinui_core::engine::data::{DataContent, DataId};
use shinui_core::engine::graph::{Graph, InputSource, NodeKind, OutputDest, PortRef, PortType, ProcessLookup};
use shinui_core::engine::{BufferId, RenderRequest, SpliceInfo};
use shinui_core::model::cdp::def::{IoKind, ParamValue};
use shinui_core::model::cdp::pipeline::FormantExtractionMode;
use shinui_core::model::formant::FormantBufferKind;

use crate::AppState;

/// A transform's last preview, kept so Apply commits exactly what was shown.
pub struct CurvePreview {
    key: String,
    values: Vec<ParamValue>,
    points: Vec<(f64, f64)>,
    template: Option<Vec<u8>>,
}

#[derive(Default)]
pub struct DataState {
    pub previews: Mutex<HashMap<DataId, CurvePreview>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DataInfo {
    id: DataId,
    parent: Option<BufferId>,
    name: String,
    /// "curve", "formants" or "snapshot".
    kind: &'static str,
    start_secs: f64,
    /// Its own length in seconds (a curve: up to its last point; formants: CDP's).
    len_secs: f64,
    /// A curve edited since it was extracted, loaded or saved.
    dirty: bool,
    path: Option<String>,
    /// A curve with CDP's pitch file behind it (transforms need one).
    can_transform: bool,
    can_undo: bool,
    can_redo: bool,
    generation: u64,
}

fn info(d: &shinui_core::engine::data::DataItem) -> DataInfo {
    let (kind, len_secs, dirty, path, can_transform, can_undo, can_redo) = match &d.content {
        DataContent::Curve { curve, history } => (
            "curve",
            curve.points.last().map_or(0.0, |p| p.0),
            curve.dirty,
            curve.path.as_ref().map(|p| p.to_string_lossy().into_owned()),
            curve.binary_template.is_some(),
            history.can_undo(),
            history.can_redo(),
        ),
        DataContent::Formants { kind, bytes } => (
            if *kind == FormantBufferKind::Formant { "formants" } else { "snapshot" },
            shinui_core::model::formant::read_formant_duration_secs(bytes).unwrap_or(0.0),
            false,
            None,
            false,
            false,
            false,
        ),
    };
    DataInfo { id: d.id, parent: d.parent, name: d.name.clone(), kind, start_secs: d.start_secs, len_secs, dirty, path, can_transform, can_undo, can_redo, generation: d.generation }
}

fn item_info(state: &AppState, id: DataId) -> Result<DataInfo, String> {
    state.engine.data().get(id).map(info).ok_or_else(|| "that row is no longer open".into())
}

/// Every curve and formant row, in the order they were added.
#[tauri::command]
pub fn data_list(state: tauri::State<'_, AppState>) -> Vec<DataInfo> {
    state.engine.data().iter().map(info).collect()
}

/// Renders `graph` to its Output nodes; results land in OPEN under their file.
fn render_to_open(state: &AppState, graph: Graph, label: String) -> Result<u64, String> {
    let targets: Vec<_> = graph.nodes().iter().filter(|n| matches!(n.kind, NodeKind::Output(_))).map(|n| n.id).collect();
    let req = RenderRequest {
        graph,
        targets,
        purpose: JobPurpose::Apply,
        label,
        splice: SpliceInfo { label: String::new(), tolerance: 0 },
        result_name: String::new(),
    };
    state.engine.render(req).map(|j| j.0).map_err(|e| format!("{e:?}"))
}

fn link(g: &mut Graph, from: shinui_core::engine::graph::NodeId, to: shinui_core::engine::graph::NodeId, port: u8, state: &AppState) -> Result<(), String> {
    g.connect(PortRef { node: from, port: 0 }, PortRef { node: to, port }, state.engine.catalog()).map(|_| ()).map_err(|e| format!("{e:?}"))
}

/// The range extraction analyses: the selection, or the whole file without one.
fn extract_source(state: &AppState, buffer: BufferId) -> Result<InputSource, String> {
    let store = state.engine.buffers();
    let doc = store.get(buffer).ok_or("that file is no longer open")?.doc();
    crate::not_streamed(doc)?;
    let len = doc.len_samples();
    let (s, e) = doc.selection.map(|s| s.normalized()).filter(|(s, e)| s < e).unwrap_or((0, len));
    Ok(InputSource::BufferRange(buffer, s, e))
}

/// Extract Pitch Curve / Extract Formants (pitch or frequency bands): the selection's first
/// channel. Returns the job; the row appears under the file when it finishes.
#[tauri::command]
pub fn data_extract(buffer: BufferId, what: String, bands: Option<String>, count: Option<u32>, label: String, state: tauri::State<'_, AppState>) -> Result<u64, String> {
    let src = extract_source(&state, buffer)?;
    let mut g = Graph::new();
    let input = g.add(NodeKind::Input(src));
    let node = g.add(match what.as_str() {
        "pitch" => NodeKind::ExtractPitch,
        _ => {
            let n = count.unwrap_or(8);
            NodeKind::ExtractFormants { mode: if bands.as_deref() == Some("frequency") { FormantExtractionMode::FreqWise(n) } else { FormantExtractionMode::PitchWise(n) } }
        }
    });
    let out = g.add(NodeKind::Output(OutputDest::NewBuffer));
    link(&mut g, input, node, 0, &state)?;
    link(&mut g, node, out, 0, &state)?;
    render_to_open(&state, g, label)
}

/// Freeze Formant Snapshot at Cursor: from the file's formants that cover the cursor, or from
/// formants of the whole file extracted first (pitch bands, 8), which are added too.
#[tauri::command]
pub fn data_freeze_snapshot(buffer: BufferId, secs: f64, label: String, state: tauri::State<'_, AppState>) -> Result<u64, String> {
    {
        let store = state.engine.buffers();
        crate::not_streamed(store.get(buffer).ok_or("that file is no longer open")?.doc())?;
    }
    let covering = {
        let data = state.engine.data();
        data.formants_covering(buffer, secs).and_then(|id| data.get(id).map(|d| (id, d.start_secs)))
    };
    let mut g = Graph::new();
    match covering {
        Some((id, start)) => {
            let input = g.add(NodeKind::Input(InputSource::Data { id, ty: PortType::Formants }));
            let snap = g.add(NodeKind::FormantSnapshot { secs: secs - start });
            let out = g.add(NodeKind::Output(OutputDest::NewBuffer));
            link(&mut g, input, snap, 0, &state)?;
            link(&mut g, snap, out, 0, &state)?;
        }
        None => {
            let input = g.add(NodeKind::Input(InputSource::WholeBuffer(buffer)));
            let formants = g.add(NodeKind::ExtractFormants { mode: FormantExtractionMode::PitchWise(8) });
            let out1 = g.add(NodeKind::Output(OutputDest::NewBuffer));
            let snap = g.add(NodeKind::FormantSnapshot { secs });
            let out2 = g.add(NodeKind::Output(OutputDest::NewBuffer));
            link(&mut g, input, formants, 0, &state)?;
            link(&mut g, formants, out1, 0, &state)?;
            link(&mut g, formants, snap, 0, &state)?;
            link(&mut g, snap, out2, 0, &state)?;
        }
    }
    render_to_open(&state, g, label)
}

/// A curve's points, `(seconds from its start, Hz)`, 0 Hz where there is no pitch.
#[tauri::command]
pub fn curve_points(id: DataId, state: tauri::State<'_, AppState>) -> Result<Vec<(f64, f64)>, String> {
    state.engine.data().get(id).and_then(|d| d.curve()).map(|c| c.points.clone()).ok_or_else(|| "that curve is no longer open".into())
}

fn with_curve<R>(state: &AppState, id: DataId, f: impl FnOnce(&mut shinui_core::model::curve::PitchCurve, &mut shinui_core::model::curve_history::CurveHistory) -> R) -> Result<R, String> {
    let mut store = state.engine.data();
    let d = store.get_mut(id).ok_or("that curve is no longer open")?;
    let DataContent::Curve { curve, history } = &mut d.content else { return Err("not a curve".into()) };
    let r = f(curve, history);
    d.generation += 1;
    Ok(r)
}

/// A hand edit in the curve editor (one undo step). Points are kept in time order.
#[tauri::command]
pub fn curve_edit(id: DataId, points: Vec<(f64, f64)>, label: String, state: tauri::State<'_, AppState>) -> Result<DataInfo, String> {
    let mut points = points;
    points.sort_by(|a, b| a.0.total_cmp(&b.0));
    with_curve(&state, id, |curve, history| {
        let template = curve.binary_template.clone();
        history.apply(points, template, label, curve);
    })?;
    state.data.previews.lock().unwrap().remove(&id);
    item_info(&state, id)
}

#[tauri::command]
pub fn curve_undo(id: DataId, redo: bool, state: tauri::State<'_, AppState>) -> Result<DataInfo, String> {
    with_curve(&state, id, |curve, history| if redo { history.redo(curve) } else { history.undo(curve) })?;
    state.data.previews.lock().unwrap().remove(&id);
    item_info(&state, id)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransformEntry {
    key: String,
    title: String,
}

/// The curve → curve processes (CDP's repitch transforms), in catalog order.
#[tauri::command]
pub fn curve_transforms(state: tauri::State<'_, AppState>) -> Vec<TransformEntry> {
    state
        .engine
        .catalog()
        .processes
        .iter()
        .filter(|p| p.input == IoKind::Curve && p.output == IoKind::Curve)
        .map(|p| TransformEntry { key: p.key.clone(), title: p.title.clone() })
        .collect()
}

/// Runs a transform on a curve. `apply`: commits the result as one curve-undo step (reusing the
/// preview when it was made with the same settings); otherwise returns it for the dashed
/// preview. Returns the resulting points.
#[tauri::command]
pub async fn curve_transform(id: DataId, key: String, values: Vec<ParamValue>, apply: bool, state: tauri::State<'_, AppState>) -> Result<Vec<(f64, f64)>, String> {
    let reuse = {
        let previews = state.data.previews.lock().unwrap();
        previews.get(&id).filter(|p| p.key == key && p.values == values).map(|p| (p.points.clone(), p.template.clone()))
    };
    let (points, template) = match reuse {
        Some(r) => r,
        None => {
            let def = state.engine.catalog().process(&key).ok_or("unknown transform")?.clone();
            let (current, template) = {
                let store = state.engine.data();
                let c = store.get(id).and_then(|d| d.curve()).ok_or("that curve is no longer open")?;
                (c.points.clone(), c.binary_template.clone().ok_or("Transforms need a curve extracted from audio.")?)
            };
            let cdp_dir = PathBuf::from(&state.config.cdp_dir);
            let vals = values.clone();
            tauri::async_runtime::spawn_blocking(move || {
                shinui_core::engine::pitch::transform_curve(&cdp_dir, &def, &vals, &template, &current).map(|(p, t)| (p, Some(t)))
            })
            .await
            .map_err(|e| e.to_string())??
        }
    };
    if apply {
        let title = state.engine.catalog().process(&key).map_or(key.clone(), |d| d.title.clone());
        with_curve(&state, id, |curve, history| history.apply(points.clone(), template.clone(), title, curve))?;
        state.data.previews.lock().unwrap().remove(&id);
    } else {
        state.data.previews.lock().unwrap().insert(id, CurvePreview { key, values, points: points.clone(), template });
    }
    Ok(points)
}

/// Save Curve…: CDP's text breakpoints (one "time Hz" per line).
#[tauri::command]
pub fn curve_save(id: DataId, path: String, state: tauri::State<'_, AppState>) -> Result<DataInfo, String> {
    with_curve(&state, id, |curve, _| -> Result<(), String> {
        shinui_core::model::curve::save_curve(curve, &path).map_err(|e| e.to_string())?;
        curve.path = Some(PathBuf::from(&path));
        curve.dirty = false;
        Ok(())
    })??;
    item_info(&state, id)
}

/// Load Pitch Curve…: under `parent` from its start (decided 2026-12-10), or a row of its own.
#[tauri::command]
pub fn curve_load(path: String, parent: Option<BufferId>, state: tauri::State<'_, AppState>) -> Result<DataInfo, String> {
    let curve = shinui_core::model::curve::load_curve(&path).map_err(|e| e.to_string())?;
    let id = state.engine.data().insert_curve(parent, 0.0, curve);
    item_info(&state, id)
}

#[tauri::command]
pub fn data_rename(id: DataId, name: String, state: tauri::State<'_, AppState>) -> Result<DataInfo, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Not a name.".into());
    }
    {
        let mut store = state.engine.data();
        let d = store.get_mut(id).ok_or("that row is no longer open")?;
        d.name = name.to_string();
        if let DataContent::Curve { curve, .. } = &mut d.content {
            curve.name = name.to_string();
        }
    }
    item_info(&state, id)
}

#[tauri::command]
pub fn data_close(id: DataId, state: tauri::State<'_, AppState>) {
    state.engine.data().remove(id);
    state.data.previews.lock().unwrap().remove(&id);
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormantView {
    /// Time slices (1 for a snapshot) × bins, row-major, in dB (0 = the loudest).
    windows: usize,
    bins: usize,
    db: Vec<f32>,
    len_secs: f64,
}

/// The formant picture's data: CDP's spectral envelope per analysis window, despiked as
/// tui-wave draws it.
#[tauri::command]
pub fn formant_view(id: DataId, state: tauri::State<'_, AppState>) -> Result<FormantView, String> {
    let store = state.engine.data();
    let (_, bytes) = store.get(id).and_then(|d| d.formants()).ok_or("that row is no longer open")?;
    let env = shinui_core::model::formant::read_formant_envelope(bytes).ok_or("unreadable formant data")?;
    let env = if env.windows > 1 { env.despiked_for_display() } else { env };
    let peak = env.values.iter().copied().fold(0.0f32, f32::max).max(1e-12);
    let db = env.values.iter().map(|&v| 20.0 * (v.max(1e-12) / peak).log10()).collect();
    Ok(FormantView { windows: env.windows, bins: env.specenvcnt, db, len_secs: env.windows as f64 / env.arate.max(1e-9) })
}
