//! A patch as the node window sends it (M3): the graph in a form that crosses the Tauri bridge
//! and can be stashed or saved. Node ids are the window's own and are kept, so errors, cache
//! status and previews come back tied to the nodes on the canvas. Ids, list order and canvas
//! positions never reach a cache key (see the tests).

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::engine::buffers::BufferId;
use crate::engine::data::DataId;
use crate::engine::graph::{Graph, GraphError, InputSource, NodeFiles, NodeId, NodeKind, OutputDest, OutputLength, PortRef, PortType, ProcessLookup, ProcessNode};
use crate::model::cdp::pipeline::FormantExtractionMode;
use crate::model::cdp::def::ParamValue;
use crate::model::cdp::envelope_bank::EnvelopeBank;
use crate::model::cdp::pipeline::PvocSettings;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct Patch {
    pub nodes: Vec<PatchNode>,
    #[serde(default)]
    pub edges: Vec<PatchEdge>,
    /// Automation curves, normalized 0–1 on both axes (time is 0–100 % of the node's input).
    #[serde(default)]
    pub envelopes: EnvelopeBank,
    /// The node window's current variation, for process nodes whose seed is at 0
    /// (`ProcessDef::varies`): their cache seed, so one Render's results are reused and the next
    /// Render (a new variation) renders them anew (decided 2026-12-15). Never saved.
    #[serde(default, skip_serializing)]
    pub variation: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PatchNode {
    pub id: u32,
    pub kind: PatchKind,
    #[serde(default)]
    pub bypass: bool,
    #[serde(default)]
    pub pos: (f32, f32),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PatchKind {
    Input { source: PatchSource },
    Output {
        dest: PatchDest,
        /// Older patches have none: the source's length.
        #[serde(default)]
        length: PatchLength,
    },
    Process {
        key: String,
        values: Vec<ParamValue>,
        #[serde(default)]
        seed: Option<u64>,
        #[serde(default)]
        inlets: Option<u8>,
        #[serde(default)]
        photo: Option<PathBuf>,
    },
    Analyse { points: u32, overlap: u32 },
    Resynthesise,
    /// M1′ L.
    ExtractPitch,
    /// `bands`: "pitch" (bands per octave) or "frequency" (channels per band).
    ExtractFormants { bands: String, count: u32 },
    FormantSnapshot { secs: f64 },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PatchSource {
    Selection { buffer: u64 },
    Whole { buffer: u64 },
    Range { buffer: u64, start: usize, end: usize },
    File { path: PathBuf },
    Unassigned,
    /// A curve or formant row in OPEN; `data`: "curve", "formants" or "snapshot".
    Data { id: u64, data: String },
    CurveFile { path: PathBuf },
}

/// The patch's name for a data row's type.
fn data_type(name: &str) -> PortType {
    match name {
        "formants" => PortType::Formants,
        "snapshot" => PortType::Snapshot,
        _ => PortType::Curve,
    }
}

fn data_name(ty: PortType) -> &'static str {
    match ty {
        PortType::Formants => "formants",
        PortType::Snapshot => "snapshot",
        _ => "curve",
    }
}

/// An Output's Length (decided 2026-12-21): see `OutputLength`.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PatchLength {
    #[default]
    Source,
    Plus { secs: f64 },
    Exactly { secs: f64 },
}

impl PatchLength {
    /// Seconds are kept within 0–600, as the node window offers.
    fn to_length(self) -> OutputLength {
        let c = |s: f64| if s.is_finite() { s.clamp(0.0, 600.0) } else { 0.0 };
        match self {
            PatchLength::Source => OutputLength::Source,
            PatchLength::Plus { secs } => OutputLength::Plus(c(secs)),
            PatchLength::Exactly { secs } => OutputLength::Exactly(c(secs)),
        }
    }
    fn from_length(l: OutputLength) -> Self {
        match l {
            OutputLength::Source => PatchLength::Source,
            OutputLength::Plus(secs) => PatchLength::Plus { secs },
            OutputLength::Exactly(secs) => PatchLength::Exactly { secs },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PatchDest {
    ReplaceSelection { buffer: u64 },
    NewBuffer,
    File { path: PathBuf },
}

/// A cable from a node's outlet into one of another node's inlets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PatchEdge {
    pub from: u32,
    pub to: u32,
    #[serde(default)]
    pub inlet: u8,
}

/// Why a cable or node of the patch didn't make it into the graph.
#[derive(Debug, Clone, PartialEq)]
pub enum PatchProblem {
    DuplicateNode(u32),
    Edge { index: usize, error: GraphError },
}

impl PatchSource {
    fn to_source(&self) -> InputSource {
        match self {
            PatchSource::Selection { buffer } => InputSource::BufferSelection(BufferId(*buffer)),
            PatchSource::Whole { buffer } => InputSource::WholeBuffer(BufferId(*buffer)),
            PatchSource::Range { buffer, start, end } => InputSource::BufferRange(BufferId(*buffer), *start, *end),
            PatchSource::File { path } => InputSource::File(path.clone()),
            PatchSource::Unassigned => InputSource::Unassigned,
            PatchSource::Data { id, data } => InputSource::Data { id: DataId(*id), ty: data_type(data) },
            PatchSource::CurveFile { path } => InputSource::CurveFile(path.clone()),
        }
    }

    fn from_source(s: &InputSource) -> Self {
        match s {
            InputSource::BufferSelection(b) => PatchSource::Selection { buffer: b.0 },
            InputSource::WholeBuffer(b) => PatchSource::Whole { buffer: b.0 },
            InputSource::BufferRange(b, start, end) => PatchSource::Range { buffer: b.0, start: *start, end: *end },
            InputSource::File(p) => PatchSource::File { path: p.clone() },
            InputSource::Unassigned => PatchSource::Unassigned,
            InputSource::Data { id, ty } => PatchSource::Data { id: id.0, data: data_name(*ty).into() },
            InputSource::CurveFile(p) => PatchSource::CurveFile { path: p.clone() },
        }
    }
}

impl PatchDest {
    fn to_dest(&self) -> OutputDest {
        match self {
            PatchDest::ReplaceSelection { buffer } => OutputDest::ReplaceSelection(BufferId(*buffer)),
            PatchDest::NewBuffer => OutputDest::NewBuffer,
            PatchDest::File { path } => OutputDest::File(path.clone()),
        }
    }

    fn from_dest(d: &OutputDest) -> Self {
        match d {
            OutputDest::ReplaceSelection(b) => PatchDest::ReplaceSelection { buffer: b.0 },
            OutputDest::NewBuffer => PatchDest::NewBuffer,
            OutputDest::File(p) => PatchDest::File { path: p.clone() },
        }
    }
}

impl PatchKind {
    fn to_kind(&self) -> NodeKind {
        match self {
            PatchKind::Input { source } => NodeKind::Input(source.to_source()),
            PatchKind::Output { dest, .. } => NodeKind::Output(dest.to_dest()),
            PatchKind::Process { key, values, seed, inlets, photo } => NodeKind::Process(ProcessNode {
                key: key.clone(),
                values: values.clone(),
                seed: *seed,
                inlets: *inlets,
                files: NodeFiles { photo: photo.clone() },
            }),
            PatchKind::Analyse { points, overlap } => NodeKind::Analyse { pvoc: PvocSettings { points: *points, overlap: *overlap } },
            PatchKind::Resynthesise => NodeKind::Resynthesise,
            PatchKind::ExtractPitch => NodeKind::ExtractPitch,
            PatchKind::ExtractFormants { bands, count } => NodeKind::ExtractFormants {
                mode: if bands == "frequency" { FormantExtractionMode::FreqWise(*count) } else { FormantExtractionMode::PitchWise(*count) },
            },
            PatchKind::FormantSnapshot { secs } => NodeKind::FormantSnapshot { secs: *secs },
        }
    }

    fn from_kind(k: &NodeKind) -> Self {
        match k {
            NodeKind::Input(s) => PatchKind::Input { source: PatchSource::from_source(s) },
            NodeKind::Output(d) => PatchKind::Output { dest: PatchDest::from_dest(d), length: PatchLength::Source },
            // Never in a patch: Graph::pad_for_lengths adds it, and from_graph leaves it out.
            NodeKind::PadSilence { .. } => PatchKind::Resynthesise,
            NodeKind::Process(p) => PatchKind::Process {
                key: p.key.clone(),
                values: p.values.clone(),
                seed: p.seed,
                inlets: p.inlets,
                photo: p.files.photo.clone(),
            },
            NodeKind::Analyse { pvoc } => PatchKind::Analyse { points: pvoc.points, overlap: pvoc.overlap },
            NodeKind::Resynthesise => PatchKind::Resynthesise,
            NodeKind::ExtractPitch => PatchKind::ExtractPitch,
            NodeKind::ExtractFormants { mode } => match mode {
                FormantExtractionMode::PitchWise(n) => PatchKind::ExtractFormants { bands: "pitch".into(), count: *n },
                FormantExtractionMode::FreqWise(n) => PatchKind::ExtractFormants { bands: "frequency".into(), count: *n },
            },
            NodeKind::FormantSnapshot { secs } => PatchKind::FormantSnapshot { secs: *secs },
        }
    }
}

impl Patch {
    /// The engine's graph, with the patch's own node ids. Cables that can't be made (a wrong
    /// type, a taken inlet, an unknown node) are left out and reported, so the rest of the patch
    /// still checks and renders.
    pub fn to_graph(&self, lookup: &dyn ProcessLookup) -> (Graph, Vec<PatchProblem>) {
        let mut g = Graph::new();
        let mut problems = Vec::new();
        for n in &self.nodes {
            if !g.add_with_id(NodeId(n.id), n.kind.to_kind(), n.bypass, n.pos) {
                problems.push(PatchProblem::DuplicateNode(n.id));
            }
        }
        for (index, e) in self.edges.iter().enumerate() {
            let from = PortRef { node: NodeId(e.from), port: 0 };
            let to = PortRef { node: NodeId(e.to), port: e.inlet };
            if let Err(error) = g.connect(from, to, lookup) {
                problems.push(PatchProblem::Edge { index, error });
            }
        }
        g.envelopes = self.envelopes.clone();
        for n in &self.nodes {
            if let PatchKind::Output { length, .. } = &n.kind {
                g.output_lengths.insert(NodeId(n.id), length.to_length());
            }
        }
        g.pad_for_lengths();
        if let Some(v) = self.variation {
            for n in &self.nodes {
                let Some(node) = g.node_mut(NodeId(n.id)) else { continue };
                if let NodeKind::Process(p) = &mut node.kind {
                    if p.seed.is_none() && lookup.process(&p.key).is_some_and(|d| d.varies(&p.values)) {
                        // One seed per node, so two such nodes don't share a variation.
                        p.seed = Some(v ^ (n.id as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15));
                    }
                }
            }
        }
        (g, problems)
    }

    pub fn from_graph(g: &Graph) -> Self {
        Patch {
            nodes: g
                .nodes()
                .iter()
                .filter(|n| !matches!(n.kind, NodeKind::PadSilence { .. }))
                .map(|n| {
                    let mut kind = PatchKind::from_kind(&n.kind);
                    if let PatchKind::Output { length, .. } = &mut kind {
                        *length = PatchLength::from_length(g.output_lengths.get(&n.id).copied().unwrap_or_default());
                    }
                    PatchNode { id: n.id.0, kind, bypass: n.bypass, pos: n.pos }
                })
                .collect(),
            // A pad's cables leave from its Input again.
            edges: {
                let is_pad = |id: NodeId| matches!(g.node(id).map(|n| &n.kind), Some(NodeKind::PadSilence { .. }));
                let source_of = |id: NodeId| g.edges().iter().find(|e| e.to.node == id).map_or(id, |e| e.from.node);
                g.edges()
                    .iter()
                    .filter(|e| !is_pad(e.to.node))
                    .map(|e| {
                        let from = if is_pad(e.from.node) { source_of(e.from.node) } else { e.from.node };
                        PatchEdge { from: from.0, to: e.to.node.0, inlet: e.to.port }
                    })
                    .collect()
            },
            envelopes: g.envelopes.clone(),
            variation: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::cache::{compute_keys, KeyContext, KeyHasher};
    use crate::model::cdp::CdpCatalog;
    use std::sync::{Arc, OnceLock};

    const WAV: &str = "bounce_bounce";

    fn catalog() -> Arc<CdpCatalog> {
        static CAT: OnceLock<Arc<CdpCatalog>> = OnceLock::new();
        Arc::clone(CAT.get_or_init(|| Arc::new(CdpCatalog::load(None).0)))
    }

    fn chain(ids: [u32; 3], gain: f64) -> Patch {
        Patch {
            nodes: vec![
                PatchNode { id: ids[0], kind: PatchKind::Input { source: PatchSource::Whole { buffer: 1 } }, bypass: false, pos: (0.0, 0.0) },
                PatchNode {
                    id: ids[1],
                    kind: PatchKind::Process { key: WAV.into(), values: vec![ParamValue::Number(gain)], seed: None, inlets: None, photo: None },
                    bypass: false,
                    pos: (100.0, 0.0),
                },
                PatchNode { id: ids[2], kind: PatchKind::Output { dest: PatchDest::NewBuffer, length: PatchLength::Source }, bypass: false, pos: (200.0, 0.0) },
            ],
            edges: vec![PatchEdge { from: ids[0], to: ids[1], inlet: 0 }, PatchEdge { from: ids[1], to: ids[2], inlet: 0 }],
            envelopes: EnvelopeBank::default(),
            variation: None,
        }
    }

    /// The key of one node of the patch, with buffer 1 standing in for fixed audio.
    fn node_key(p: &Patch, node: u32) -> crate::engine::cache::CacheKey {
        let cat = catalog();
        let (g, problems) = p.to_graph(cat.as_ref());
        assert!(problems.is_empty(), "{problems:?}");
        let v = g.validate(cat.as_ref());
        let program = |_| String::from("p");
        let input = |_: &InputSource| Some(KeyHasher::new().str("audio").finish());
        let file = |_: &std::path::Path| None;
        let ctx = KeyContext { catalog_fingerprint: 1, program_identity: &program, input_identity: &input, file_identity: &file };
        compute_keys(&g, &v, cat.as_ref(), &ctx)[&NodeId(node)]
    }

    #[test]
    fn a_patch_survives_json_and_keeps_its_ids() {
        let p = chain([7, 3, 42], 2.0);
        let json = serde_json::to_string(&p).unwrap();
        let back: Patch = serde_json::from_str(&json).unwrap();
        assert_eq!(back, p);
        let (g, problems) = back.to_graph(catalog().as_ref());
        assert!(problems.is_empty());
        assert!(g.node(NodeId(42)).is_some());
        assert_eq!(Patch::from_graph(&g), p);
    }

    #[test]
    fn keys_ignore_ids_order_and_positions_but_not_values() {
        let a = chain([1, 2, 3], 2.0);
        let mut b = chain([30, 10, 20], 2.0);
        b.nodes.reverse();
        b.edges.reverse();
        for n in &mut b.nodes {
            n.pos = (n.pos.0 + 55.0, 9.0);
        }
        assert_eq!(node_key(&a, 2), node_key(&b, 10));
        assert_ne!(node_key(&a, 2), node_key(&chain([1, 2, 3], 3.0), 2));
    }

    #[test]
    fn a_bad_cable_is_reported_and_the_rest_kept() {
        let mut p = chain([1, 2, 3], 2.0);
        p.edges.push(PatchEdge { from: 1, to: 3, inlet: 0 }); // the Output's inlet is taken
        p.nodes.push(p.nodes[0].clone()); // id 1 twice
        let (g, problems) = p.to_graph(catalog().as_ref());
        assert_eq!(g.edges().len(), 2);
        assert!(problems.contains(&PatchProblem::DuplicateNode(1)));
        assert!(matches!(problems.iter().find(|p| matches!(p, PatchProblem::Edge { .. })), Some(PatchProblem::Edge { index: 2, error: GraphError::InletTaken { .. } })));
    }

    /// An Output with a Length puts silence after the Inputs upstream; the patch itself, saved
    /// again, has no pad node and keeps the length (decided 2026-12-21).
    #[test]
    fn output_length_pads_the_inputs_upstream_only() {
        let src = PatchKind::Input { source: PatchSource::File { path: "/x.wav".into() } };
        let out = |length| PatchKind::Output { dest: PatchDest::NewBuffer, length };
        let p = Patch {
            nodes: vec![
                PatchNode { id: 1, kind: src.clone(), bypass: false, pos: (0.0, 0.0) },
                PatchNode { id: 2, kind: out(PatchLength::Plus { secs: 3.0 }), bypass: false, pos: (0.0, 0.0) },
                PatchNode { id: 3, kind: src, bypass: false, pos: (0.0, 0.0) },
                PatchNode { id: 4, kind: out(PatchLength::Source), bypass: false, pos: (0.0, 0.0) },
            ],
            edges: vec![PatchEdge { from: 1, to: 2, inlet: 0 }, PatchEdge { from: 3, to: 4, inlet: 0 }],
            envelopes: Default::default(),
            variation: None,
        };
        let (g, problems) = p.to_graph(&std::collections::HashMap::<String, crate::model::cdp::def::ProcessDef>::new());
        assert!(problems.is_empty(), "{problems:?}");
        let pads: Vec<_> = g.nodes().iter().filter(|n| matches!(n.kind, NodeKind::PadSilence { .. })).collect();
        assert_eq!(pads.len(), 1, "only the Input feeding the lengthened Output");
        let pad = pads[0].id;
        assert!(g.edges().iter().any(|e| e.from.node == NodeId(1) && e.to.node == pad));
        assert!(g.edges().iter().any(|e| e.from.node == pad && e.to.node == NodeId(2)));
        assert!(g.edges().iter().any(|e| e.from.node == NodeId(3) && e.to.node == NodeId(4)));
        let back = Patch::from_graph(&g);
        assert_eq!(back.nodes.len(), 4);
        assert_eq!(back.edges.len(), 2);
        assert!(back.nodes.iter().any(|n| n.kind == PatchKind::Output { dest: PatchDest::NewBuffer, length: PatchLength::Plus { secs: 3.0 } }));
    }

}
