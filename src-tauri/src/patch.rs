//! Commands for the node window (M3): check a patch as it is edited, and render it.
//!
//! Problems go back as codes with the nodes and cables they concern, not as sentences: the
//! wording is the window's (user-visible text).

use serde::Serialize;
use shinui_core::cdp::runner::JobPurpose;
use shinui_core::commands::cdp::timing_tolerance;
use shinui_core::engine::graph::{GraphError, GraphWarning, NodeId, NodeKind, PortType, ProcessLookup};
use shinui_core::engine::patch::{Patch, PatchProblem};
use shinui_core::engine::scheduler::{RenderError, RenderRequest, SpliceInfo};

use crate::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiCheck {
    nodes: Vec<UiNodeCheck>,
    problems: Vec<UiProblem>,
    warnings: Vec<UiProblem>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UiNodeCheck {
    id: u32,
    /// Declared inlet types; empty when the node's process is unknown or unsupported.
    inlets: Vec<&'static str>,
    /// What the node puts out after sets are propagated; `None` for an Output or a node that
    /// can't be checked.
    outlet: Option<&'static str>,
    /// Its result is in the cache, under this key (hex).
    cached: Option<String>,
    /// It can be keyed: its inputs are all connected and known.
    ready: bool,
}

/// One problem, as a code with what it concerns. `edge` is an index into the patch's edges.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiProblem {
    code: &'static str,
    node: Option<u32>,
    edge: Option<usize>,
    /// The other nodes involved (a cycle), or the inlet concerned.
    nodes: Vec<u32>,
    inlet: Option<u8>,
    /// Numbers that go into the message (a minimum count, FFT sizes).
    numbers: Vec<u64>,
    /// A type mismatch's cable type and inlet type.
    types: Vec<&'static str>,
}

fn port(t: PortType) -> &'static str {
    match t {
        PortType::Audio => "audio",
        PortType::Spectral => "spectral",
        PortType::AudioSet => "audioSet",
        PortType::Curve => "curve",
        PortType::Formants => "formants",
        PortType::Snapshot => "snapshot",
    }
}

fn problem(code: &'static str) -> UiProblem {
    UiProblem { code, node: None, edge: None, nodes: vec![], inlet: None, numbers: vec![], types: vec![] }
}

/// The patch edge a graph error is about, by matching its ends.
fn edge_index(patch: &Patch, from: NodeId, to: NodeId, inlet: u8) -> Option<usize> {
    patch.edges.iter().position(|e| e.from == from.0 && e.to == to.0 && e.inlet == inlet)
}

fn graph_problem(e: &GraphError, patch: &Patch) -> UiProblem {
    let mut p = match e {
        GraphError::UnknownNode(_) => problem("unknownNode"),
        GraphError::UnknownProcess { .. } => problem("unknownProcess"),
        GraphError::UnsupportedProcess { .. } => problem("unsupportedProcess"),
        GraphError::TooFewInlets { min, got, .. } => UiProblem { numbers: vec![*min as u64, *got as u64], ..problem("tooFewInlets") },
        GraphError::NoSuchPort { port, .. } => UiProblem { inlet: Some(port.port), ..problem("noSuchPort") },
        GraphError::TypeMismatch { edge, from, to } => UiProblem {
            edge: edge_index(patch, edge.from.node, edge.to.node, edge.to.port),
            inlet: Some(edge.to.port),
            types: vec![port(*from), port(*to)],
            ..problem("typeMismatch")
        },
        GraphError::InletTaken { inlet } => UiProblem { inlet: Some(inlet.port), ..problem("inletTaken") },
        GraphError::SelfLoop { .. } => problem("selfLoop"),
        GraphError::Cycle { nodes } => UiProblem { nodes: nodes.iter().map(|n| n.0).collect(), ..problem("cycle") },
        GraphError::MissingInput { inlet } => UiProblem { inlet: Some(inlet.port), ..problem("missingInput") },
        GraphError::SetIntoSelection { .. } => problem("setIntoSelection"),
        GraphError::SpectralSettingsDiffer { a, b, .. } => {
            UiProblem { numbers: vec![a.points.into(), a.overlap.into(), b.points.into(), b.overlap.into()], ..problem("spectralSettingsDiffer") }
        }
        GraphError::BypassNotPossible { .. } => problem("bypassNotPossible"),
    };
    p.node = e.node().map(|n| n.0);
    p
}

/// Checks a patch without running anything. The window calls it (debounced) after each edit.
#[tauri::command]
pub fn graph_check(patch: Patch, state: tauri::State<'_, AppState>) -> UiCheck {
    let check = state.engine.check(&patch);
    let mut problems: Vec<UiProblem> = check
        .problems
        .iter()
        .map(|p| match p {
            PatchProblem::DuplicateNode(id) => UiProblem { node: Some(*id), ..problem("duplicateNode") },
            PatchProblem::Edge { index, error } => UiProblem { edge: Some(*index), ..graph_problem(error, &patch) },
        })
        .collect();
    problems.extend(check.validation.errors.iter().map(|e| graph_problem(e, &patch)));
    let warnings = check
        .validation
        .warnings
        .iter()
        .map(|w| match w {
            GraphWarning::DualSpectralIntoSpectral { edge } => UiProblem {
                node: Some(edge.to.node.0),
                edge: edge_index(&patch, edge.from.node, edge.to.node, edge.to.port),
                ..problem("dualSpectralIntoSpectral")
            },
        })
        .collect();
    let nodes = check
        .graph
        .nodes()
        .iter()
        .map(|n| {
            let ports = check.ports.get(&n.id).and_then(|p| p.as_ref().ok());
            let key = check.keys.get(&n.id);
            UiNodeCheck {
                id: n.id.0,
                inlets: ports.map(|p| p.inlets.iter().map(|t| port(*t)).collect()).unwrap_or_default(),
                outlet: check.validation.outlet_types.get(&n.id).map(|t| port(*t)).or_else(|| ports.and_then(|p| p.outlet).map(port)),
                cached: key.filter(|_| check.cached.contains(&n.id)).map(|k| k.to_string()),
                ready: key.is_some(),
            }
        })
        .collect();
    UiCheck { nodes, problems, warnings }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPatchArgs {
    patch: Patch,
    /// Output nodes to deliver, or the node to listen at.
    targets: Vec<u32>,
    preview: bool,
    job_label: String,
    undo_label: String,
    result_name: String,
}

/// Why a patch can't render, as codes (see [`UiProblem`]).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiRenderRefused {
    problems: Vec<UiProblem>,
}

/// Renders a patch: its Output nodes, or (a preview) the node being listened at. Returns the job.
#[tauri::command]
pub fn render_patch(args: RenderPatchArgs, state: tauri::State<'_, AppState>) -> Result<u64, UiRenderRefused> {
    let catalog = state.engine.catalog();
    let (graph, _) = args.patch.to_graph(catalog);
    let targets: Vec<NodeId> = args.targets.iter().map(|&t| NodeId(t)).collect();
    // A replaced selection keeps its markers within the loosest timing of any process upstream.
    let part = graph.upstream(&targets);
    let points = graph
        .nodes()
        .iter()
        .filter_map(|n| match &n.kind {
            NodeKind::Analyse { pvoc } if part.contains(&n.id) => Some(pvoc.points),
            _ => None,
        })
        .max()
        .unwrap_or(graph.defaults.pvoc.points);
    let tolerance = graph
        .nodes()
        .iter()
        .filter(|n| part.contains(&n.id))
        .filter_map(|n| match &n.kind {
            NodeKind::Process(p) => catalog.process(&p.key).map(|d| timing_tolerance(d.category, points)),
            _ => None,
        })
        .max()
        .unwrap_or(0);
    let req = RenderRequest {
        graph,
        targets,
        purpose: if args.preview { JobPurpose::Preview } else { JobPurpose::Apply },
        label: args.job_label,
        splice: SpliceInfo { label: args.undo_label, tolerance },
        result_name: args.result_name,
    };
    state.engine.render(req).map(|j| j.0).map_err(|e| UiRenderRefused {
        problems: match e {
            RenderError::Invalid(errors) => errors.iter().map(|e| graph_problem(e, &args.patch)).collect(),
            RenderError::MissingInput(n) => vec![UiProblem { node: Some(n.0), ..problem("inputNotOpen") }],
            RenderError::StreamedInput(n) => vec![UiProblem { node: Some(n.0), ..problem("inputStreamed") }],
            RenderError::NoTargets => vec![problem("nothingToRender")],
        },
    })
}

/// The definition a process node runs with: the catalog's, or a Mixer's with one gain and invert
/// per inlet.
#[tauri::command]
pub fn node_process_def(key: String, inlets: Option<u8>, state: tauri::State<'_, AppState>) -> Option<shinui_core::model::cdp::def::ProcessDef> {
    let p = shinui_core::engine::graph::ProcessNode { key, values: vec![], seed: None, inlets, files: Default::default() };
    shinui_core::engine::graph::node_def(&p, state.engine.catalog())
}

/// Disk cache use: (bytes, limit).
#[tauri::command]
pub fn cache_usage(state: tauri::State<'_, AppState>) -> (u64, u64) {
    state.engine.cache_usage()
}

/// Empties the cache except what's in use. Returns the bytes freed.
#[tauri::command]
pub fn clear_cache(state: tauri::State<'_, AppState>) -> u64 {
    state.engine.clear_cache()
}

fn parse_key(key: &str) -> Option<shinui_core::engine::cache::CacheKey> {
    shinui_core::engine::cache::CacheKey::parse(key)
}

/// Drops one node's cached result ("Re-render this node").
#[tauri::command]
pub fn forget_result(key: String, state: tauri::State<'_, AppState>) {
    if let Some(k) = parse_key(&key) {
        state.engine.forget_result(k);
    }
}

/// The size of a cached result, in bytes.
#[tauri::command]
pub fn result_bytes(key: String, state: tauri::State<'_, AppState>) -> Option<u64> {
    parse_key(&key).and_then(|k| state.engine.result_bytes(k))
}

/// A cached audio result's outline for a node card: the peak level in each of `columns` slices,
/// over all channels. Empty when the result isn't cached or isn't audio.
#[tauri::command]
pub fn result_peaks(key: String, columns: usize, state: tauri::State<'_, AppState>) -> Vec<f32> {
    let Some(out) = parse_key(&key).and_then(|k| state.engine.result(k)) else { return vec![] };
    let shinui_core::engine::value::Value::Audio(a) = &out.value else { return vec![] };
    let len = a.channels.iter().map(Vec::len).max().unwrap_or(0);
    if len == 0 || columns == 0 {
        return vec![];
    }
    (0..columns)
        .map(|c| {
            let (s, e) = (c * len / columns, ((c + 1) * len / columns).max(c * len / columns + 1).min(len));
            a.channels.iter().flat_map(|ch| ch.get(s..e.min(ch.len())).unwrap_or(&[]).iter()).fold(0.0f32, |m, x| m.max(x.abs()))
        })
        .collect()
}

/// A cached pitch curve or formant result, for the small graph on its node (M1′ L).
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ResultData {
    Curve { points: Vec<(f64, f64)> },
    /// Windows × bins in dB (0 = loudest); one window for a snapshot.
    Formants { windows: usize, bins: usize, db: Vec<f32> },
    None,
}

#[tauri::command]
pub fn result_data(key: String, state: tauri::State<'_, AppState>) -> ResultData {
    use shinui_core::engine::value::Value;
    let Some(out) = parse_key(&key).and_then(|k| state.engine.result(k)) else { return ResultData::None };
    match &out.value {
        Value::Curve(c) => ResultData::Curve { points: c.points.as_ref().clone() },
        Value::Formants(f) => match shinui_core::model::formant::read_formant_envelope(&f.bytes) {
            Some(env) => {
                let peak = env.values.iter().copied().fold(0.0f32, f32::max).max(1e-12);
                ResultData::Formants { windows: env.windows, bins: env.specenvcnt, db: env.values.iter().map(|&v| 20.0 * (v.max(1e-12) / peak).log10()).collect() }
            }
            None => ResultData::None,
        },
        _ => ResultData::None,
    }
}

/// Patch files (slice 2): the window builds and reads the JSON; these only touch the disk, and
/// only files named `*.shinui-patch` (decided 2026-12-08).
const PATCH_EXT: &str = ".shinui-patch";

#[tauri::command]
pub fn read_patch_file(path: String) -> Result<String, String> {
    if !path.ends_with(PATCH_EXT) {
        return Err("not a .shinui-patch file".into());
    }
    std::fs::read_to_string(&path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_patch_file(path: String, contents: String) -> Result<(), String> {
    if !path.ends_with(PATCH_EXT) {
        return Err("not a .shinui-patch file".into());
    }
    // Write beside it and rename, so a failed save never leaves half a patch.
    let tmp = format!("{path}.saving");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// A process's starting values for a node (M3 slice 3): times are fractions of the node's input
/// (the engine's seeding with a 1-second length), and the time-based kinds — time lists,
/// `focus freeze` markers, tables with a time column — come wrapped as relative times, which the
/// engine projects onto the real input at run time. Curve-only settings stay breakpoints over
/// 0–1; the window turns them into curves of their own.
#[tauri::command]
pub fn node_form(key: String, state: tauri::State<'_, AppState>) -> Option<crate::ProcessForm> {
    use shinui_core::model::cdp::def::ParamValue;
    let def = state.engine.catalog().process(&key)?.clone();
    let (def, values) = shinui_core::engine::forms::form_for(&def, None, None);
    let values = def
        .params
        .iter()
        .zip(values)
        .map(|(p, v)| match shinui_core::engine::preset_port::relative_column(p, &v) {
            Some(column) => ParamValue::RelativeTimes { value: Box::new(v), column },
            None => v,
        })
        .collect();
    Some(crate::ProcessForm { def, values })
}

/// One tui-wave chain for the import list (slice 4).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChainEntry {
    name: String,
    steps: usize,
    /// "user": ~/.config/tui-wave/cdp_chains; "vector": the Vector Chain presets shipped in docs/.
    group: &'static str,
    path: String,
}

fn tui_wave_chains_dir() -> std::path::PathBuf {
    let config = std::env::var("XDG_CONFIG_HOME").map(std::path::PathBuf::from).unwrap_or_else(|_| {
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".config")
    });
    config.join("tui-wave").join("cdp_chains")
}

/// The Vector Chain presets: the repository's `docs/` for a build from source, else the data
/// folder where a release install puts them.
fn vector_chains_dir() -> std::path::PathBuf {
    let source = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../docs/vector-chain-presets");
    if source.is_dir() {
        return source;
    }
    shinui_core::config::data_home().join("vector-chain-presets")
}

fn chains_in(dir: &std::path::Path, group: &'static str) -> Vec<ChainEntry> {
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut out: Vec<ChainEntry> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("toml"))
        .filter_map(|p| {
            let text = std::fs::read_to_string(&p).ok()?;
            let chain = shinui_core::model::cdp::chain_preset::chain_from_toml(&text).ok()?;
            Some(ChainEntry { name: chain.name, steps: chain.steps.len(), group, path: p.display().to_string() })
        })
        .collect();
    out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out
}

#[tauri::command]
pub fn list_tui_chains() -> Vec<ChainEntry> {
    let mut all = chains_in(&tui_wave_chains_dir(), "user");
    all.extend(chains_in(&vector_chains_dir(), "vector"));
    all
}

/// A tui-wave chain as a patch (see `engine::import`).
#[tauri::command]
pub fn import_tui_chain(path: String, state: tauri::State<'_, AppState>) -> Result<(String, Patch), String> {
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let chain = shinui_core::model::cdp::chain_preset::chain_from_toml(&text)?;
    let patch = shinui_core::engine::import::chain_to_patch(&chain, state.engine.catalog());
    Ok((chain.name, patch))
}


// ---- presets (decided 2026-12-09) ---------------------------------------------------------------

use shinui_core::model::cdp::def::ParamValue;

/// A stored preset's values as node `key` holds them (`engine::preset_port::preset_to_node`).
#[tauri::command]
pub fn preset_to_node(key: String, values: Vec<ParamValue>, duration: Option<f64>, input: Option<f64>, state: tauri::State<'_, AppState>) -> Result<Vec<ParamValue>, String> {
    let def = state.engine.catalog().process(&key).ok_or("unknown process")?.clone();
    Ok(shinui_core::engine::preset_port::preset_to_node(&def, &values, duration, input))
}

/// A node's values in the stored form, over `duration` seconds.
#[tauri::command]
pub fn preset_from_node(values: Vec<ParamValue>, bank: shinui_core::model::cdp::envelope_bank::EnvelopeBank, duration: f64) -> Result<Vec<ParamValue>, String> {
    shinui_core::engine::preset_port::node_to_preset(&values, &bank, duration)
}

/// The length in seconds of a cached result, if it is cached.
#[tauri::command]
pub fn result_seconds(key: String, state: tauri::State<'_, AppState>) -> Option<f64> {
    use shinui_core::engine::value::Value;
    let out = parse_key(&key).and_then(|k| state.engine.result(k))?;
    match &out.value {
        Value::Audio(a) => Some(a.duration_secs()),
        Value::Spectral(s) => Some(s.len_samples as f64 / f64::from(s.sample_rate.max(1))),
        _ => None,
    }
}

fn config_dir() -> std::path::PathBuf {
    std::env::var("XDG_CONFIG_HOME").map(std::path::PathBuf::from).unwrap_or_else(|_| {
        std::path::PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".config")
    })
}
fn patch_presets_dir() -> std::path::PathBuf {
    config_dir().join("shinui").join("patch_presets")
}
/// A preset name as a file name: only `%` and `/` (and NUL) are escaped, so any name round-trips.
fn preset_file(name: &str) -> Result<std::path::PathBuf, String> {
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." {
        return Err("a preset needs a name".into());
    }
    let enc: String = name.chars().map(|c| match c { '%' => "%25".into(), '/' => "%2F".into(), '\0' => "%00".into(), c => c.to_string() }).collect();
    Ok(patch_presets_dir().join(format!("{enc}{PATCH_EXT}")))
}
fn preset_name(file: &str) -> Option<String> {
    let enc = file.strip_suffix(PATCH_EXT)?;
    Some(enc.replace("%2F", "/").replace("%00", "\0").replace("%25", "%"))
}

/// Your patch presets, by name.
#[tauri::command]
pub fn list_patch_presets() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(patch_presets_dir())
        .map(|d| d.filter_map(|e| e.ok()).filter_map(|e| preset_name(&e.file_name().to_string_lossy())).collect())
        .unwrap_or_default();
    names.sort_by_key(|n| n.to_lowercase());
    names
}

#[tauri::command]
pub fn read_patch_preset(name: String) -> Result<String, String> {
    std::fs::read_to_string(preset_file(&name)?).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn write_patch_preset(name: String, contents: String) -> Result<(), String> {
    let path = preset_file(&name)?;
    std::fs::create_dir_all(patch_presets_dir()).map_err(|e| e.to_string())?;
    shinui_core::model::atomic::write_atomically(&path, |staging| std::fs::write(staging, &contents)).map_err(|e| e.to_string())
}

/// Renames one of your patch presets; refuses to overwrite another.
#[tauri::command]
pub fn rename_patch_preset(from: String, to: String) -> Result<(), String> {
    let (a, b) = (preset_file(&from)?, preset_file(&to)?);
    if a != b && b.exists() {
        return Err(format!("“{}” already exists", to.trim()));
    }
    std::fs::rename(a, b).map_err(|e| e.to_string())
}

/// Removes one of your patch presets.
#[tauri::command]
pub fn delete_patch_preset(name: String) -> Result<(), String> {
    std::fs::remove_file(preset_file(&name)?).map_err(|e| e.to_string())
}
