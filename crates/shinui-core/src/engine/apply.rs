//! Applying one process from the editor: the small graph the engine renders for it.
//!
//! Input (the selection) → [Analyse →] Process → [Resynthesise →] Output, with extra inputs for
//! two-input and multi-input processes, no input for generators and photo sonifiers, and no
//! Output for a preview (the result stays in the cache to be played).
//!
//! Copied as behaviour from tui-wave (`cdp_run`, `cdp_process_range`, `process_forces_new_buffer`):
//! - the range is the selection, or the whole buffer without one; optionally snapped to zero
//!   crossings; a DISTMORE process whose selection holds fewer than two head/tail pairs widens to
//!   the whole buffer (the user's call in tui-wave, 2026-07-27);
//! - some processes always write a new buffer (generators, photo sonifiers, processes that
//!   change the channel count, multi-input processes, interactive and some Praat groups).

use std::path::PathBuf;

use crate::cdp::runner::JobPurpose;
use crate::engine::buffers::{BufferId, BufferStore};
use crate::engine::graph::{Graph, InputSource, NodeFiles, NodeId, NodeKind, OutputDest, PortRef, ProcessLookup, ProcessNode};
use crate::engine::pool::JobId;
use crate::engine::scheduler::{Engine, RenderError, RenderRequest, SpliceInfo};
use crate::model::cdp::def::{Backend, IoKind, ParamKind, ParamValue, ProcessDef};
use crate::model::cdp::envelope_bank::EnvelopeBank;
use crate::model::cdp::pipeline::{PvocSettings, MIN_HEAD_TAIL_PAIRS};

/// Where an Apply puts its result, when the process lets the user choose.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyDest {
    Selection,
    NewBuffer,
}

#[derive(Debug, Clone)]
pub struct ApplyRequest {
    /// The buffer whose selection is processed. `None` only for processes that read no audio.
    pub buffer: Option<BufferId>,
    pub key: String,
    pub values: Vec<ParamValue>,
    pub envelopes: EnvelopeBank,
    pub dest: ApplyDest,
    /// Second / further inputs, in order (whole buffers or files).
    pub extra_inputs: Vec<InputSource>,
    pub photo: Option<PathBuf>,
    /// FFT settings for spectral processes.
    pub pvoc: PvocSettings,
    pub snap_to_zero: bool,
    /// A preview renders into the cache and delivers nothing.
    pub preview: bool,
    /// User-visible labels, chosen by the caller: the jobs-list entry and the undo step.
    pub job_label: String,
    pub undo_label: String,
    /// Sources for the process's parameter inlets (`graph::param_inlets`), in that order;
    /// `None` leaves an optional one empty (M1′ L: formant data for Formants / Oneform Put).
    pub param_inputs: Vec<Option<InputSource>>,
    /// A name for a result opened as a new file, instead of "<source> – <process>" (UPIC's kept
    /// arcs: "<result name> – arc N").
    pub result_name: Option<String>,
    /// For a process whose values ask for a new variation each run (`ProcessDef::varies`): the
    /// cache key's seed. The panel keeps one per preview, so Apply reuses the preview it heard
    /// (decided 2026-12-15). `None` there: a new one each run.
    pub variation: Option<u64>,
}

#[derive(Debug)]
pub enum ApplyError {
    UnknownProcess(String),
    /// The process reads audio and no buffer was given (or it is closed).
    NoBuffer,
    EmptyBuffer,
    /// The selection's channel count doesn't suit the process.
    Channels(String),
    /// A photo sonifier without a picture.
    MissingPhoto,
    /// The Mixer and the Crossfade combine several inputs: they work in the node window only.
    NeedsGraph,
    /// Wrong number of inputs for the process (`max: None` = no upper limit).
    InputCount { min: usize, max: Option<usize>, got: usize },
    Graph(crate::engine::graph::GraphError),
    Render(RenderError),
}

/// Whether a process always writes its result to a new buffer (tui-wave's
/// `process_forces_new_buffer`).
pub fn forces_new_buffer(def: &ProcessDef) -> bool {
    def.output_new_buffer
        || def.output == IoKind::WavGlob
        || matches!(def.input, IoKind::None | IoKind::Photo)
        || praat_opens_new_buffer(def)
}

fn praat_opens_new_buffer(def: &ProcessDef) -> bool {
    if def.backend() != Backend::Praat {
        return false;
    }
    crate::model::cdp::cdp_group(def).is_some_and(|g| matches!(g.name, "Generative" | "Vector Chain" | "Praat+CDP"))
        || def.params.iter().any(|p| matches!(p.kind, ParamKind::FolderPath))
        || declares_a_channel_count(&def.title)
        || matches!(def.input, IoKind::VariadicWav | IoKind::GroupedWav)
        || def.interactive
}

/// A digit, then optionally a separator, right before "channel" ("8-channel", "4 channel").
fn declares_a_channel_count(title: &str) -> bool {
    let lower = title.to_lowercase();
    lower.match_indices("channel").any(|(at, _)| {
        lower[..at].trim_end_matches(['-', ' ']).chars().next_back().is_some_and(|c| c.is_ascii_digit())
    })
}

/// The name of a result opened as a new buffer: "<source> – <process>", or the process title
/// for a process that reads no buffer (decided 2026-12-07).
pub fn result_name(lookup: &dyn ProcessLookup, source_stem: &str, req: &ApplyRequest) -> String {
    if let Some(name) = &req.result_name {
        return name.clone();
    }
    let title = lookup.process(&req.key).map_or_else(|| req.key.clone(), |d| d.title.clone());
    let reads_audio = lookup.process(&req.key).is_some_and(|d| d.reads_audio_with(&req.values));
    if reads_audio && !source_stem.is_empty() { format!("{source_stem} \u{2013} {title}") } else { title }
}

/// The range an apply runs over (tui-wave's `cdp_process_range`).
pub fn process_range(store: &BufferStore, buffer: BufferId, def: &ProcessDef, snap: bool) -> Option<(usize, usize)> {
    let doc = store.get(buffer)?.doc();
    let total = doc.len_samples();
    if total == 0 {
        return None;
    }
    let (s, e) = doc.selection.map(|sel| sel.normalized()).unwrap_or((0, total));
    let (s, e) = if snap { doc.snap_range_to_zero_crossing(s, e) } else { (s, e) };
    let range = if s < e { (s, e) } else { (0, total) };
    if !def.needs_head_tail_marks || range == (0, total) {
        return Some(range);
    }
    let pairs = doc.head_tail_marks.iter().filter(|&&m| m >= range.0 && m < range.1).count() / 2;
    Some(if pairs >= MIN_HEAD_TAIL_PAIRS { range } else { (0, total) })
}

/// The graph, targets and splice settings for an apply.
pub fn build_apply(
    lookup: &dyn ProcessLookup,
    store: &BufferStore,
    req: &ApplyRequest,
) -> Result<(Graph, Vec<NodeId>, SpliceInfo), ApplyError> {
    let def = lookup.process(&req.key).ok_or_else(|| ApplyError::UnknownProcess(req.key.clone()))?;
    if def.backend() == Backend::Native {
        return Err(ApplyError::NeedsGraph);
    }
    let reads_audio = def.reads_audio_with(&req.values);
    let spectral = matches!(def.input, IoKind::Ana | IoKind::DualAna);
    if def.input == IoKind::Photo && req.photo.is_none() {
        return Err(ApplyError::MissingPhoto);
    }
    let (min, max, _) = def.input_arity();
    // A process that reads the selection only in some modes takes exactly what its mode reads
    // (Kotoński's Selected Sound object; Corpus Concatenative Codec's Build and Draw modes).
    let (min, max) = if def.praat_input_when.is_some() || !def.praat_input_any.is_empty() {
        let n = def.mode_input_count(&req.values);
        (n, Some(n))
    } else {
        (min, max)
    };
    let got = if reads_audio { 1 + req.extra_inputs.len() } else { 0 };
    if got < min || max.is_some_and(|m| got > m) {
        return Err(ApplyError::InputCount { min, max, got });
    }
    if let Some(b) = req.buffer.filter(|_| reads_audio) {
        let width = store.get(b).ok_or(ApplyError::NoBuffer)?.doc().channel_count();
        if let Some(Err(reason)) = def.input_source_channels(width) {
            return Err(ApplyError::Channels(reason));
        }
    }
    let mut g = Graph::new();
    g.envelopes = req.envelopes.clone();
    let port = |node, port| PortRef { node, port };
    let connect = |g: &mut Graph, from: NodeId, to: NodeId, p: u8| -> Result<(), ApplyError> {
        g.connect(port(from, 0), port(to, p), lookup).map(|_| ()).map_err(ApplyError::Graph)
    };

    // Inputs: the selection first, then the extra inputs.
    let mut sources: Vec<NodeId> = Vec::new();
    if reads_audio {
        let buffer = req.buffer.ok_or(ApplyError::NoBuffer)?;
        let (s, e) = process_range(store, buffer, def, req.snap_to_zero).ok_or(ApplyError::EmptyBuffer)?;
        sources.push(g.add(NodeKind::Input(InputSource::BufferRange(buffer, s, e))));
        for extra in &req.extra_inputs {
            sources.push(g.add(NodeKind::Input(extra.clone())));
        }
    }
    let inlets = matches!(def.input, IoKind::VariadicWav).then(|| sources.len() as u8);
    let process = g.add(NodeKind::Process(ProcessNode {
        key: req.key.clone(),
        values: if req.preview { def.preview_values(&req.values) } else { req.values.clone() },
        // A process whose effect is outside its result gets a fresh key each run, so the cache
        // never stands in for it (PlayMultichannel, 2026-12-13). The seed reaches only the key.
        seed: if def.praat_uncached {
            Some(fresh_seed())
        } else if def.varies(&req.values) {
            Some(req.variation.unwrap_or_else(fresh_seed))
        } else {
            None
        },
        inlets,
        files: NodeFiles { photo: req.photo.clone() },
    }));
    for (i, &src) in sources.iter().enumerate() {
        if spectral {
            let ana = g.add(NodeKind::Analyse { pvoc: req.pvoc });
            connect(&mut g, src, ana, 0)?;
            connect(&mut g, ana, process, i as u8)?;
        } else {
            connect(&mut g, src, process, i as u8)?;
        }
    }
    // Parameter inlets come after the audio or spectral ones.
    for (k, src) in req.param_inputs.iter().enumerate() {
        if let Some(src) = src {
            let n = g.add(NodeKind::Input(src.clone()));
            connect(&mut g, n, process, (sources.len() + k) as u8)?;
        }
    }
    let last = if spectral {
        let r = g.add(NodeKind::Resynthesise);
        connect(&mut g, process, r, 0)?;
        r
    } else {
        process
    };

    let target = if req.preview {
        last
    } else {
        let dest = match (req.dest, req.buffer) {
            (ApplyDest::Selection, Some(b)) if !forces_new_buffer(def) => OutputDest::ReplaceSelection(b),
            _ => OutputDest::NewBuffer,
        };
        let out = g.add(NodeKind::Output(dest));
        connect(&mut g, last, out, 0)?;
        out
    };
    let tolerance = crate::commands::cdp::timing_tolerance(def.category, req.pvoc.points);
    Ok((g, vec![target], SpliceInfo { label: req.undo_label.clone(), tolerance }))
}

impl Engine {
    /// Applies (or previews) one process from the editor.
    pub fn apply_process(&self, req: ApplyRequest) -> Result<JobId, ApplyError> {
        // An apply that splices into a buffer waits for any apply already running on it, and
        // snapshots the buffer when its turn comes (decided 2026-12-07).
        if !req.preview && req.dest == ApplyDest::Selection {
            let def = self.catalog().process(&req.key).ok_or_else(|| ApplyError::UnknownProcess(req.key.clone()))?;
            if let (Some(buffer), false) = (req.buffer, forces_new_buffer(def)) {
                return self.queue_apply(buffer, req);
            }
        }
        let (graph, targets, splice) = {
            let store = self.buffers();
            build_apply(self.catalog(), &store, &req)?
        };
        let purpose = if req.preview { JobPurpose::Preview } else { JobPurpose::Apply };
        let stem = req.buffer.and_then(|b| self.buffers().get(b).map(|b| b.stem())).unwrap_or_default();
        let result_name = result_name(self.catalog(), &stem, &req);
        self.render(RenderRequest { graph, targets, purpose, label: req.job_label, splice, result_name }).map_err(ApplyError::Render)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::cdp::CdpCatalog;

    #[test]
    fn channel_count_titles_are_recognised() {
        assert!(declares_a_channel_count("8-Channel Spatializer"));
        assert!(declares_a_channel_count("Make 4 channel"));
        assert!(!declares_a_channel_count("Channel Swap"));
    }

    #[test]
    fn a_spectral_apply_wraps_the_process_in_analyse_and_resynthesise() {
        let cat = CdpCatalog::load(None).0;
        let mut store = BufferStore::new();
        let doc = crate::model::document::Document { channels: vec![vec![0.0f32; 1000]; 2].into(), ..Default::default() };
        let b = store.insert(doc);
        let def = cat.process("blur_avrg").unwrap();
        let req = ApplyRequest {
            buffer: Some(b),
            key: "blur_avrg".into(),
            values: def.params.iter().map(|p| p.default_value()).collect(),
            envelopes: EnvelopeBank::default(),
            dest: ApplyDest::Selection,
            extra_inputs: vec![],
            param_inputs: vec![],
            result_name: None,
            variation: None,
            photo: None,
            pvoc: PvocSettings { points: 2048, overlap: 4 },
            snap_to_zero: false,
            preview: false,
            job_label: "job".into(),
            undo_label: "undo".into(),
        };
        let (g, targets, splice) = build_apply(&cat, &store, &req).unwrap();
        let kinds: Vec<&str> = g
            .nodes()
            .iter()
            .map(|n| match n.kind {
                NodeKind::Input(_) => "input",
                NodeKind::Analyse { pvoc } => if pvoc.points == 2048 { "analyse2048" } else { "analyse" },
                NodeKind::Process(_) => "process",
                NodeKind::Resynthesise => "resynth",
                NodeKind::Output(OutputDest::ReplaceSelection(_)) => "splice",
                NodeKind::Output(_) => "other-output",
                NodeKind::ExtractPitch | NodeKind::ExtractFormants { .. } | NodeKind::FormantSnapshot { .. } => "data",
                NodeKind::PadSilence { .. } => "pad",
            })
            .collect();
        assert_eq!(kinds, ["input", "process", "analyse2048", "resynth", "splice"]);
        assert!(g.validate(&cat).is_ok());
        assert_eq!(targets.len(), 1);
        assert_eq!(splice.tolerance, 4096, "pvoc tolerance is two FFT sizes");
    }

    #[test]
    fn generators_always_open_a_new_buffer_and_need_no_buffer() {
        let cat = CdpCatalog::load(None).0;
        let store = BufferStore::new();
        let def = cat.process("multiosc_multiosc_3").unwrap();
        let req = ApplyRequest {
            buffer: None,
            key: def.key.clone(),
            values: def.params.iter().map(|p| p.default_value()).collect(),
            envelopes: EnvelopeBank::default(),
            dest: ApplyDest::Selection,
            extra_inputs: vec![],
            param_inputs: vec![],
            result_name: None,
            variation: None,
            photo: None,
            pvoc: PvocSettings::default(),
            snap_to_zero: false,
            preview: false,
            job_label: String::new(),
            undo_label: String::new(),
        };
        let (g, _, _) = build_apply(&cat, &store, &req).unwrap();
        assert!(g.nodes().iter().any(|n| matches!(n.kind, NodeKind::Output(OutputDest::NewBuffer))));
        assert!(!g.nodes().iter().any(|n| matches!(n.kind, NodeKind::Input(_))));
    }
}

/// A cache seed no earlier run has used.
pub fn fresh_seed() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos() as u64)
}
