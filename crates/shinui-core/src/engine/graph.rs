//! The processing graph: nodes, typed ports, edges, validation and warnings.
//!
//! A graph is what the engine renders. The node window edits one directly. An apply from the
//! editor builds a small one (Input → Process → Output, with Analyse and Resynthesise around a
//! spectral process). See `docs/executor-design.md` §4.
//!
//! This module is pure: no I/O, no audio, no external programs. Ports come from the process
//! definitions (`ProcessDef.input` / `.output`), looked up through [`ProcessLookup`].

use std::collections::{HashMap, HashSet, VecDeque};
use std::fmt;
use std::path::PathBuf;

use crate::engine::BufferId;
use crate::model::cdp::def::{IoKind, ParamValue, ProcessDef};
use crate::model::cdp::envelope_bank::EnvelopeBank;
use crate::model::cdp::native::{CROSSFADE_KEY, MIXER_KEY};
use crate::model::cdp::pipeline::PvocSettings;
use crate::model::cdp::CdpCatalog;

// ------------------------------------------------------------------------------------- types

/// A node's identity within its graph. Never reused after the node is removed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct NodeId(pub u32);

impl fmt::Display for NodeId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "#{}", self.0)
    }
}

/// What travels on a cable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PortType {
    Audio,
    /// pvoc analysis data: one `.ana` file per channel.
    Spectral,
    /// Any number of audio results, known only after the run (CDP glob outputs such as
    /// distcut). Downstream single-input audio nodes run once per item (design note §4.2).
    AudioSet,
    /// A pitch curve (M1′ L).
    Curve,
    /// CDP formant data over time.
    Formants,
    /// One frozen instant of formant data.
    Snapshot,
}

/// Where an Input node takes its audio from.
#[derive(Debug, Clone, PartialEq)]
pub enum InputSource {
    BufferSelection(BufferId),
    WholeBuffer(BufferId),
    /// An exact frame range of a buffer (start, end), as the editor computes it for an apply
    /// (zero-crossing snap, the DISTMORE widening).
    BufferRange(BufferId, usize, usize),
    File(PathBuf),
    /// A saved patch whose buffer was never saved; a source must be picked before it renders.
    Unassigned,
    /// A pitch curve or formant data under an open file (M1′ L); `ty` is what it holds
    /// (`Curve`, `Formants` or `Snapshot`), so ports are known without the store.
    Data { id: crate::engine::data::DataId, ty: PortType },
    /// A pitch curve saved as text breakpoints.
    CurveFile(PathBuf),
}

impl InputSource {
    /// What an Input node with this source puts out.
    pub fn outlet(&self) -> PortType {
        match self {
            InputSource::Data { ty, .. } => *ty,
            InputSource::CurveFile(_) => PortType::Curve,
            _ => PortType::Audio,
        }
    }
}

/// Where an Output node sends its result.
#[derive(Debug, Clone, PartialEq)]
pub enum OutputDest {
    ReplaceSelection(BufferId),
    NewBuffer,
    File(PathBuf),
}

/// Inputs of a process node that are files, not cables: the photo of a Praat image sonifier.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct NodeFiles {
    pub photo: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProcessNode {
    /// `ProcessDef.key` (CDP, Praat, Airwindows or native).
    pub key: String,
    pub values: Vec<ParamValue>,
    pub seed: Option<u64>,
    /// The inlet count of a node whose count is chosen by the user: a multi-input process
    /// (`IoKind::VariadicWav`) or the Mixer. Ignored for every other process.
    pub inlets: Option<u8>,
    pub files: NodeFiles,
}

/// How long an Output's result is (decided 2026-12-21). `Plus` and `Exactly` give the Inputs
/// upstream silence at their end before the chain runs ([`Graph::pad_for_lengths`]), so tails
/// of processes that keep their input's length have room; `Exactly` then pads or cuts the
/// result to that many seconds.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub enum OutputLength {
    #[default]
    Source,
    Plus(f64),
    Exactly(f64),
}

#[derive(Debug, Clone, PartialEq)]
pub enum NodeKind {
    Input(InputSource),
    Output(OutputDest),
    /// Silence appended to an Input's audio for the Output lengths downstream (one per Output,
    /// the longest wins). Added by [`Graph::pad_for_lengths`], never by the user.
    PadSilence { specs: Vec<OutputLength> },
    Process(ProcessNode),
    /// `pvoc anal`: audio → spectral, with this node's FFT settings.
    Analyse { pvoc: PvocSettings },
    /// `pvoc synth`: spectral → audio.
    Resynthesise,
    /// CDP pitch extraction (first channel): audio → pitch curve (M1′ L).
    ExtractPitch,
    /// `formants get`: audio → formant data, sized by pitch or frequency bands.
    ExtractFormants { mode: crate::model::cdp::pipeline::FormantExtractionMode },
    /// `formants get` then `oneform get` at `secs` into the input: audio → snapshot.
    FormantSnapshot { secs: f64 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct Node {
    pub id: NodeId,
    pub kind: NodeKind,
    pub bypass: bool,
    /// Position on the node window's canvas; the engine ignores it.
    pub pos: (f32, f32),
}

/// One end of a cable: a node and a port index on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct PortRef {
    pub node: NodeId,
    pub port: u8,
}

/// A cable from an outlet to an inlet. An inlet takes at most one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Edge {
    pub from: PortRef,
    pub to: PortRef,
}

#[derive(Debug, Clone, PartialEq)]
pub struct GraphDefaults {
    /// FFT settings a new Analyse node starts with.
    pub pvoc: PvocSettings,
}

impl Default for GraphDefaults {
    fn default() -> Self {
        Self { pvoc: PvocSettings::default() }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Graph {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    pub defaults: GraphDefaults,
    /// Automation curves, normalized 0–1 on both axes; parameters point at them with
    /// `ParamValue::EnvelopeRef` and they are projected onto each node's input at run time.
    pub envelopes: EnvelopeBank,
    /// Each Output's length; an Output not in the map keeps its source's length.
    pub output_lengths: HashMap<NodeId, OutputLength>,
    next_id: u32,
}

/// Finds process definitions by key. Implemented for the catalog, and for plain maps in tests.
pub trait ProcessLookup {
    fn process(&self, key: &str) -> Option<&ProcessDef>;
}

impl ProcessLookup for CdpCatalog {
    fn process(&self, key: &str) -> Option<&ProcessDef> {
        self.processes.iter().find(|p| p.key == key)
    }
}

impl ProcessLookup for HashMap<String, ProcessDef> {
    fn process(&self, key: &str) -> Option<&ProcessDef> {
        self.get(key)
    }
}

// ------------------------------------------------------------------------------------ errors

#[derive(Debug, Clone, PartialEq)]
pub enum GraphError {
    UnknownNode(NodeId),
    UnknownProcess { node: NodeId, key: String },
    /// A process whose input or output kind graphs don't support yet (curve tools, grouped
    /// input). They stay editor-only for now (design note §4.2).
    UnsupportedProcess { node: NodeId, key: String, reason: &'static str },
    /// A multi-input node's inlet count is below what the process needs.
    TooFewInlets { node: NodeId, min: usize, got: usize },
    NoSuchPort { port: PortRef, outlet: bool },
    TypeMismatch { edge: Edge, from: PortType, to: PortType },
    InletTaken { inlet: PortRef },
    SelfLoop { node: NodeId },
    Cycle { nodes: Vec<NodeId> },
    MissingInput { inlet: PortRef },
    /// A set of results reaching an Output that replaces a selection: there is one selection.
    SetIntoSelection { node: NodeId },
    /// The two inputs of a two-input spectral node were analysed with different FFT settings.
    /// Spectral data can't be converted, so this can't run.
    SpectralSettingsDiffer { node: NodeId, a: PvocSettings, b: PvocSettings },
    /// Bypass is only defined where the first inlet and the outlet have the same type.
    BypassNotPossible { node: NodeId },
}

impl GraphError {
    /// The node the error is about, for the UI to mark and for a render to decide whether
    /// the error is in its part of the graph.
    pub fn node(&self) -> Option<NodeId> {
        match self {
            GraphError::UnknownNode(n)
            | GraphError::UnknownProcess { node: n, .. }
            | GraphError::UnsupportedProcess { node: n, .. }
            | GraphError::TooFewInlets { node: n, .. }
            | GraphError::SelfLoop { node: n }
            | GraphError::SetIntoSelection { node: n }
            | GraphError::SpectralSettingsDiffer { node: n, .. }
            | GraphError::BypassNotPossible { node: n } => Some(*n),
            GraphError::NoSuchPort { port, .. } => Some(port.node),
            GraphError::TypeMismatch { edge, .. } => Some(edge.to.node),
            GraphError::InletTaken { inlet } | GraphError::MissingInput { inlet } => Some(inlet.node),
            GraphError::Cycle { nodes } => nodes.first().copied(),
        }
    }
}

/// Something that renders but probably isn't what the user wants. Never blocks a render.
#[derive(Debug, Clone, PartialEq)]
pub enum GraphWarning {
    /// A two-input spectral node feeds another spectral process directly. Resynthesising in
    /// between usually sounds different: tui-wave measured the correlation drop from 0.94 to
    /// 0.52 on `[combine mean, blur avrg]` (`pipeline::plan_dual_ana`).
    DualSpectralIntoSpectral { edge: Edge },
}

/// The result of [`Graph::validate`].
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Validation {
    pub errors: Vec<GraphError>,
    pub warnings: Vec<GraphWarning>,
    /// The nodes in an order where every node comes after all its inputs. Nodes in a cycle
    /// are left out.
    pub order: Vec<NodeId>,
    /// The type each node actually puts out, after sets are propagated.
    pub outlet_types: HashMap<NodeId, PortType>,
}

impl Validation {
    pub fn is_ok(&self) -> bool {
        self.errors.is_empty()
    }

    /// The errors that concern any of `nodes`. A render only needs its own part of the graph to
    /// be valid; a half-built branch elsewhere must not block it.
    pub fn errors_within<'a>(&'a self, nodes: &'a HashSet<NodeId>) -> impl Iterator<Item = &'a GraphError> {
        self.errors.iter().filter(move |e| e.node().is_none_or(|n| nodes.contains(&n)))
    }
}

/// The definition a process node runs with. Usually the catalog's entry; a Mixer with more
/// inputs than the catalog's gets a definition with a gain and invert parameter per input.
pub fn node_def(p: &ProcessNode, lookup: &dyn ProcessLookup) -> Option<ProcessDef> {
    if p.key == MIXER_KEY {
        let legs = p.inlets.map_or(2, usize::from).max(2);
        return Some(crate::model::cdp::native::mixer_def(legs));
    }
    lookup.process(&p.key).cloned()
}

// ------------------------------------------------------------------------------------- ports

/// A node's ports as its kind declares them, before sets are propagated.
#[derive(Debug, Clone, PartialEq)]
pub struct Ports {
    pub inlets: Vec<PortType>,
    /// `None` for an Output node.
    pub outlet: Option<PortType>,
    /// Inlets that may stay empty (a pitch-curve parameter's: the node then uses its own
    /// curve). Same length as `inlets`.
    pub optional: Vec<bool>,
}

impl Ports {
    pub fn new(inlets: Vec<PortType>, outlet: Option<PortType>) -> Self {
        let optional = vec![false; inlets.len()];
        Self { inlets, outlet, optional }
    }
}

/// Inlets a process gets for some of its parameters, after its audio or spectral inlets, in
/// parameter order: a formant parameter takes formant data (required); a pitch-curve
/// parameter takes a curve (optional). `(parameter index, type, required)`.
pub fn param_inlets(def: &ProcessDef) -> Vec<(usize, PortType, bool)> {
    use crate::model::cdp::def::{CurveAxis, ParamKind};
    use crate::model::formant::FormantBufferKind;
    def.params
        .iter()
        .enumerate()
        .filter_map(|(i, p)| match &p.kind {
            ParamKind::FormantBufferRef { buffer_kind: FormantBufferKind::Formant, .. } => Some((i, PortType::Formants, true)),
            ParamKind::FormantBufferRef { buffer_kind: FormantBufferKind::Snapshot, .. } => Some((i, PortType::Snapshot, true)),
            _ if p.required_envelope && p.curve_axis == CurveAxis::PitchTrack => Some((i, PortType::Curve, false)),
            _ => None,
        })
        .collect()
}

/// The ports of a process, from its definition.
pub fn process_ports(node: NodeId, p: &ProcessNode, def: &ProcessDef) -> Result<Ports, GraphError> {
    use PortType::*;
    let unsupported = |reason| GraphError::UnsupportedProcess { node, key: p.key.clone(), reason };

    if def.key == MIXER_KEY || def.key == CROSSFADE_KEY {
        let (n, min) = if def.key == MIXER_KEY { (p.inlets.map_or(2, usize::from), 2) } else { (2, 2) };
        if n < min {
            return Err(GraphError::TooFewInlets { node, min, got: n });
        }
        return Ok(Ports::new(vec![Audio; n], Some(Audio)));
    }

    // A process that reads the selection only in some modes has an audio inlet only then
    // (Kotoński's Selected Sound object; Corpus Concatenative Codec's Build and Draw modes).
    let mode_input = def.praat_input_when.is_some() || !def.praat_input_any.is_empty();
    let mut inlets = match def.input {
        _ if mode_input => vec![Audio; def.mode_input_count(&p.values)],
        IoKind::None | IoKind::Photo => vec![],
        IoKind::Wav | IoKind::WavGlob => vec![Audio],
        IoKind::Ana => vec![Spectral],
        IoKind::DualWav => vec![Audio, Audio],
        IoKind::DualAna => vec![Spectral, Spectral],
        IoKind::VariadicWav => {
            let (min, _, _) = def.input_arity();
            let n = p.inlets.map_or(min, usize::from);
            if n < min {
                return Err(GraphError::TooFewInlets { node, min, got: n });
            }
            vec![Audio; n]
        }
        IoKind::GroupedWav => return Err(unsupported("grouped multi-input processes are editor-only for now")),
        IoKind::Curve => vec![Curve],
    };
    let outlet = match def.output {
        IoKind::Ana | IoKind::DualAna => Spectral,
        IoKind::WavGlob => AudioSet,
        IoKind::Curve => Curve,
        _ => Audio,
    };
    let mut optional = vec![false; inlets.len()];
    for (_, ty, required) in param_inlets(def) {
        inlets.push(ty);
        optional.push(!required);
    }
    Ok(Ports { inlets, outlet: Some(outlet), optional })
}

impl Node {
    /// This node's declared ports.
    pub fn ports(&self, lookup: &dyn ProcessLookup) -> Result<Ports, GraphError> {
        use PortType::*;
        match &self.kind {
            NodeKind::Input(src) => Ok(Ports::new(vec![], Some(src.outlet()))),
            NodeKind::Output(_) => Ok(Ports::new(vec![Audio], None)),
            NodeKind::PadSilence { .. } => Ok(Ports::new(vec![Audio], Some(Audio))),
            NodeKind::Analyse { .. } => Ok(Ports::new(vec![Audio], Some(Spectral))),
            NodeKind::Resynthesise => Ok(Ports::new(vec![Spectral], Some(Audio))),
            NodeKind::ExtractPitch => Ok(Ports::new(vec![Audio], Some(Curve))),
            NodeKind::ExtractFormants { .. } => Ok(Ports::new(vec![Audio], Some(Formants))),
            NodeKind::FormantSnapshot { .. } => Ok(Ports::new(vec![Audio], Some(Snapshot))),
            NodeKind::Process(p) => {
                let def = lookup
                    .process(&p.key)
                    .ok_or_else(|| GraphError::UnknownProcess { node: self.id, key: p.key.clone() })?;
                process_ports(self.id, p, def)
            }
        }
    }
}

/// Whether a cable carrying `from` may go into an inlet declared as `to`, on a node of `kind`.
/// A set may go into an Audio inlet of a node that can take one: an Output, a Mixer, or a
/// single-input audio node, which then runs once per item.
fn accepts(from: PortType, to: PortType, kind: &NodeKind, inlet_count: usize) -> bool {
    if from == to {
        return true;
    }
    // Formant Snapshot freezes existing formant data as well as audio.
    if matches!(kind, NodeKind::FormantSnapshot { .. }) && from == PortType::Formants && to == PortType::Audio {
        return true;
    }
    // An Output takes a pitch curve or formant data too: it goes under the source in OPEN.
    if matches!(kind, NodeKind::Output(_)) && to == PortType::Audio && matches!(from, PortType::Curve | PortType::Formants | PortType::Snapshot) {
        return true;
    }
    if from != PortType::AudioSet || to != PortType::Audio {
        return false;
    }
    match kind {
        NodeKind::Output(_) => true,
        NodeKind::Process(p) if p.key == MIXER_KEY => true,
        NodeKind::Process(_) => inlet_count == 1,
        _ => false,
    }
}

// --------------------------------------------------------------------------------- editing

impl Graph {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn nodes(&self) -> &[Node] {
        &self.nodes
    }

    pub fn edges(&self) -> &[Edge] {
        &self.edges
    }

    pub fn node(&self, id: NodeId) -> Option<&Node> {
        self.nodes.iter().find(|n| n.id == id)
    }

    /// The analysis settings formant data made at `id` (Extract Formants, Formant Snapshot) must
    /// use: those of the Analyse node feeding the spectral inlet of the Put process the data
    /// ends up in, followed back through spectral processes. CDP refuses formant data whose
    /// window size differs from the analysis ("incompatible original channels count", shown as
    /// INVALID DATA; user report 2026-12-17, decided: match automatically). The default when
    /// nothing downstream says otherwise. `Err` lists the FFT sizes, ascending, when the Puts
    /// it feeds disagree (decided: an error, not the first one found).
    pub fn formant_pvoc(&self, id: NodeId) -> Result<PvocSettings, Vec<u32>> {
        let mut seen = HashSet::new();
        let mut queue = VecDeque::from([id]);
        let mut found: Vec<PvocSettings> = Vec::new();
        while let Some(n) = queue.pop_front() {
            if !seen.insert(n) {
                continue;
            }
            for e in self.edges.iter().filter(|e| e.from.node == n) {
                match self.node(e.to.node).map(|x| &x.kind) {
                    Some(NodeKind::FormantSnapshot { .. }) => queue.push_back(e.to.node),
                    Some(NodeKind::Process(_)) => found.extend(self.analysis_upstream(e.to.node)),
                    _ => {}
                }
            }
        }
        let mut sizes: Vec<u32> = found.iter().map(|p| p.points).collect();
        sizes.sort_unstable();
        sizes.dedup();
        match found.first() {
            _ if sizes.len() > 1 => Err(sizes),
            Some(first) => Ok(*first),
            None => Ok(PvocSettings::default()),
        }
    }

    /// The Analyse node behind inlet 0 of `id`, through any chain of processes.
    fn analysis_upstream(&self, id: NodeId) -> Option<PvocSettings> {
        let mut n = id;
        for _ in 0..self.nodes.len() {
            n = self.edges.iter().find(|e| e.to.node == n && e.to.port == 0)?.from.node;
            match &self.node(n)?.kind {
                NodeKind::Analyse { pvoc } => return Some(*pvoc),
                NodeKind::Process(_) => {}
                _ => return None,
            }
        }
        None
    }

    pub fn node_mut(&mut self, id: NodeId) -> Option<&mut Node> {
        self.nodes.iter_mut().find(|n| n.id == id)
    }

    pub fn add(&mut self, kind: NodeKind) -> NodeId {
        self.next_id += 1;
        let id = NodeId(self.next_id);
        self.nodes.push(Node { id, kind, bypass: false, pos: (0.0, 0.0) });
        id
    }

    /// Adds a node under an id the caller chose (a patch from the node window keeps its own ids).
    /// Returns false, adding nothing, if the id is taken.
    pub fn add_with_id(&mut self, id: NodeId, kind: NodeKind, bypass: bool, pos: (f32, f32)) -> bool {
        if self.node(id).is_some() {
            return false;
        }
        self.next_id = self.next_id.max(id.0);
        self.nodes.push(Node { id, kind, bypass, pos });
        true
    }

    /// Removes a node and every cable to or from it.
    pub fn remove(&mut self, id: NodeId) -> Option<Node> {
        let i = self.nodes.iter().position(|n| n.id == id)?;
        self.edges.retain(|e| e.from.node != id && e.to.node != id);
        Some(self.nodes.remove(i))
    }

    /// Adds a cable after checking what can be checked locally: both nodes and ports exist,
    /// the types fit, the inlet is free, and it isn't a self-loop. Cycles and set propagation
    /// are checked by [`Graph::validate`].
    pub fn connect(&mut self, from: PortRef, to: PortRef, lookup: &dyn ProcessLookup) -> Result<Edge, GraphError> {
        if from.node == to.node {
            return Err(GraphError::SelfLoop { node: from.node });
        }
        let src = self.node(from.node).ok_or(GraphError::UnknownNode(from.node))?;
        let dst = self.node(to.node).ok_or(GraphError::UnknownNode(to.node))?;
        let out = src.ports(lookup)?.outlet;
        if from.port != 0 || out.is_none() {
            return Err(GraphError::NoSuchPort { port: from, outlet: true });
        }
        let dst_ports = dst.ports(lookup)?;
        let Some(&inlet_ty) = dst_ports.inlets.get(usize::from(to.port)) else {
            return Err(GraphError::NoSuchPort { port: to, outlet: false });
        };
        let edge = Edge { from, to };
        let out = out.unwrap_or(PortType::Audio);
        let signal_inlets = dst_ports.inlets.iter().filter(|t| !matches!(t, PortType::Curve | PortType::Formants | PortType::Snapshot)).count();
        if !accepts(out, inlet_ty, &dst.kind, signal_inlets) {
            return Err(GraphError::TypeMismatch { edge, from: out, to: inlet_ty });
        }
        if self.edges.iter().any(|e| e.to == to) {
            return Err(GraphError::InletTaken { inlet: to });
        }
        self.edges.push(edge);
        Ok(edge)
    }

    /// Removes the cable into `inlet`, if any.
    pub fn disconnect(&mut self, inlet: PortRef) -> Option<Edge> {
        let i = self.edges.iter().position(|e| e.to == inlet)?;
        Some(self.edges.remove(i))
    }

    /// Puts a [`NodeKind::PadSilence`] after every audio Input that feeds an Output with a
    /// length other than `Source`. Its cables now leave from the pad. Ids are new ones past the
    /// patch's, so they never meet a node of the patch.
    pub fn pad_for_lengths(&mut self) {
        let mut outs: Vec<(NodeId, OutputLength)> = self
            .output_lengths
            .iter()
            .filter(|(id, l)| **l != OutputLength::Source && matches!(self.node(**id).map(|n| &n.kind), Some(NodeKind::Output(_))))
            .map(|(id, l)| (*id, *l))
            .collect();
        outs.sort_by_key(|(id, _)| *id);
        let mut specs: HashMap<NodeId, Vec<OutputLength>> = HashMap::new();
        for (out, len) in &outs {
            for n in self.upstream(&[*out]) {
                if let Some(NodeKind::Input(src)) = self.node(n).map(|x| &x.kind) {
                    if src.outlet() == PortType::Audio {
                        specs.entry(n).or_default().push(*len);
                    }
                }
            }
        }
        let mut inputs: Vec<(NodeId, Vec<OutputLength>)> = specs.into_iter().collect();
        inputs.sort_by_key(|(id, _)| *id);
        for (input, specs) in inputs {
            let pad = self.add(NodeKind::PadSilence { specs });
            for e in self.edges.iter_mut().filter(|e| e.from.node == input) {
                e.from.node = pad;
            }
            self.edges.push(Edge { from: PortRef { node: input, port: 0 }, to: PortRef { node: pad, port: 0 } });
        }
    }

    /// Every node that `targets` depend on, the targets included.
    pub fn upstream(&self, targets: &[NodeId]) -> HashSet<NodeId> {
        let mut seen: HashSet<NodeId> = HashSet::new();
        let mut queue: VecDeque<NodeId> = targets.iter().copied().collect();
        while let Some(n) = queue.pop_front() {
            if !seen.insert(n) {
                continue;
            }
            for e in self.edges.iter().filter(|e| e.to.node == n) {
                queue.push_back(e.from.node);
            }
        }
        seen
    }

    // ------------------------------------------------------------------------- validation

    /// Checks the whole graph and works out a run order. Every problem is reported, each tied to
    /// a node, so the UI can mark them all at once and a render can ignore the ones outside its
    /// part of the graph ([`Validation::errors_within`]).
    pub fn validate(&self, lookup: &dyn ProcessLookup) -> Validation {
        let mut v = Validation::default();
        let ids: HashSet<NodeId> = self.nodes.iter().map(|n| n.id).collect();

        // Declared ports.
        let mut ports: HashMap<NodeId, Ports> = HashMap::new();
        for node in &self.nodes {
            match node.ports(lookup) {
                Ok(p) => {
                    ports.insert(node.id, p);
                }
                Err(e) => v.errors.push(e),
            }
        }

        // Edges: ends exist, ports exist, one cable per inlet.
        let mut into: HashMap<PortRef, Edge> = HashMap::new();
        let mut good_edges = Vec::new();
        for &e in &self.edges {
            if e.from.node == e.to.node {
                v.errors.push(GraphError::SelfLoop { node: e.from.node });
                continue;
            }
            if !ids.contains(&e.from.node) || !ids.contains(&e.to.node) {
                let missing = if ids.contains(&e.from.node) { e.to.node } else { e.from.node };
                v.errors.push(GraphError::UnknownNode(missing));
                continue;
            }
            let (Some(sp), Some(dp)) = (ports.get(&e.from.node), ports.get(&e.to.node)) else {
                continue; // that node's own error is already reported
            };
            if e.from.port != 0 || sp.outlet.is_none() {
                v.errors.push(GraphError::NoSuchPort { port: e.from, outlet: true });
                continue;
            }
            if usize::from(e.to.port) >= dp.inlets.len() {
                v.errors.push(GraphError::NoSuchPort { port: e.to, outlet: false });
                continue;
            }
            if into.insert(e.to, e).is_some() {
                v.errors.push(GraphError::InletTaken { inlet: e.to });
                continue;
            }
            good_edges.push(e);
        }

        // Every inlet needs a cable.
        for node in &self.nodes {
            if let Some(p) = ports.get(&node.id) {
                for i in 0..p.inlets.len() {
                    let inlet = PortRef { node: node.id, port: i as u8 };
                    if !into.contains_key(&inlet) && !p.optional.get(i).copied().unwrap_or(false) {
                        v.errors.push(GraphError::MissingInput { inlet });
                    }
                }
            }
        }

        // Order (Kahn). Whatever is left over sits on a cycle or behind one.
        let mut indegree: HashMap<NodeId, usize> = self.nodes.iter().map(|n| (n.id, 0)).collect();
        for e in &good_edges {
            *indegree.get_mut(&e.to.node).unwrap() += 1;
        }
        let mut ready: VecDeque<NodeId> =
            self.nodes.iter().filter(|n| indegree[&n.id] == 0).map(|n| n.id).collect();
        while let Some(n) = ready.pop_front() {
            v.order.push(n);
            for e in good_edges.iter().filter(|e| e.from.node == n) {
                let d = indegree.get_mut(&e.to.node).unwrap();
                *d -= 1;
                if *d == 0 {
                    ready.push_back(e.to.node);
                }
            }
        }
        if v.order.len() < self.nodes.len() {
            let ordered: HashSet<NodeId> = v.order.iter().copied().collect();
            let mut stuck: Vec<NodeId> = self.nodes.iter().map(|n| n.id).filter(|n| !ordered.contains(n)).collect();
            stuck.sort();
            v.errors.push(GraphError::Cycle { nodes: stuck });
        }

        // Types, in run order: propagate sets and FFT settings, check every cable.
        let mut out_ty: HashMap<NodeId, PortType> = HashMap::new();
        let mut fft: HashMap<NodeId, PvocSettings> = HashMap::new();
        for &id in &v.order {
            let node = self.node(id).unwrap();
            let Some(p) = ports.get(&id) else { continue };
            let mut gets_set = false;
            let mut inlet_fft: Vec<Option<PvocSettings>> = vec![None; p.inlets.len()];
            for (i, &declared) in p.inlets.iter().enumerate() {
                let Some(e) = into.get(&PortRef { node: id, port: i as u8 }) else { continue };
                let Some(&from) = out_ty.get(&e.from.node) else { continue };
                // Parameter inlets (curves, formants) don't count: a set runs per item through
                // a node with one audio inlet.
                let signal_inlets = p.inlets.iter().filter(|t| !matches!(t, PortType::Curve | PortType::Formants | PortType::Snapshot)).count();
                if !accepts(from, declared, &node.kind, signal_inlets) {
                    v.errors.push(GraphError::TypeMismatch { edge: *e, from, to: declared });
                    continue;
                }
                if from == PortType::AudioSet {
                    gets_set = true;
                }
                inlet_fft[i] = fft.get(&e.from.node).copied();
            }

            if let NodeKind::Output(OutputDest::ReplaceSelection(_)) = node.kind {
                if gets_set {
                    v.errors.push(GraphError::SetIntoSelection { node: id });
                }
            }

            // What this node puts out. A single-input audio process fed a set runs per item and
            // puts out a set. A Mixer (and an Output) gathers a set instead.
            let gathers = matches!(&node.kind, NodeKind::Process(pn) if pn.key == MIXER_KEY);
            if let Some(mut t) = p.outlet {
                if gets_set && !gathers && t == PortType::Audio {
                    t = PortType::AudioSet;
                }
                out_ty.insert(id, t);
            }

            // Where spectral data came from: an Analyse node's settings, carried through
            // spectral processes.
            match &node.kind {
                NodeKind::Analyse { pvoc } => {
                    fft.insert(id, *pvoc);
                }
                _ if p.outlet == Some(PortType::Spectral) => {
                    if let [Some(a), Some(b)] = inlet_fft[..] {
                        if a != b {
                            v.errors.push(GraphError::SpectralSettingsDiffer { node: id, a, b });
                        }
                    }
                    if let Some(s) = inlet_fft.iter().flatten().next() {
                        fft.insert(id, *s);
                    }
                }
                _ => {}
            }

            // Bypass passes the first inlet through, so the first inlet and the outlet must
            // have the same type.
            if node.bypass && (p.inlets.first().copied() != p.outlet || p.inlets.is_empty()) {
                v.errors.push(GraphError::BypassNotPossible { node: id });
            }
        }
        v.outlet_types = out_ty;

        // Warnings.
        for e in &good_edges {
            let (Some(src), Some(dst)) = (self.node(e.from.node), self.node(e.to.node)) else { continue };
            let is_dual_spectral = matches!(&src.kind, NodeKind::Process(p)
                if lookup.process(&p.key).is_some_and(|d| d.input == IoKind::DualAna));
            let into_spectral_process = matches!(&dst.kind, NodeKind::Process(_))
                && ports.get(&dst.id).and_then(|p| p.inlets.get(usize::from(e.to.port))) == Some(&PortType::Spectral);
            if is_dual_spectral && into_spectral_process {
                v.warnings.push(GraphWarning::DualSpectralIntoSpectral { edge: *e });
            }
        }
        v
    }
}

// ------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::OnceLock;

    fn catalog() -> &'static CdpCatalog {
        static CAT: OnceLock<CdpCatalog> = OnceLock::new();
        CAT.get_or_init(|| CdpCatalog::load(None).0)
    }

    fn process(key: &str) -> NodeKind {
        assert!(catalog().process(key).is_some(), "{key} must be in the built-in catalog");
        NodeKind::Process(ProcessNode {
            key: key.into(),
            values: vec![],
            seed: None,
            inlets: None,
            files: NodeFiles::default(),
        })
    }

    fn with_inlets(key: &str, n: u8) -> NodeKind {
        let NodeKind::Process(mut p) = process(key) else { unreachable!() };
        p.inlets = Some(n);
        NodeKind::Process(p)
    }

    fn out(n: NodeId) -> PortRef {
        PortRef { node: n, port: 0 }
    }
    fn inp(n: NodeId, port: u8) -> PortRef {
        PortRef { node: n, port }
    }

    fn analyse(points: u32) -> NodeKind {
        NodeKind::Analyse { pvoc: PvocSettings { points, overlap: 3 } }
    }

    const BUF: BufferId = BufferId(1);

    /// Input → Analyse → Blur → Resynthesise → Output: the editor's graph for a spectral apply.
    fn spectral_apply() -> (Graph, [NodeId; 5]) {
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::BufferSelection(BUF)));
        let a = g.add(analyse(1024));
        let b = g.add(process("blur_avrg"));
        let r = g.add(NodeKind::Resynthesise);
        let o = g.add(NodeKind::Output(OutputDest::ReplaceSelection(BUF)));
        let c = catalog();
        g.connect(out(i), inp(a, 0), c).unwrap();
        g.connect(out(a), inp(b, 0), c).unwrap();
        g.connect(out(b), inp(r, 0), c).unwrap();
        g.connect(out(r), inp(o, 0), c).unwrap();
        (g, [i, a, b, r, o])
    }

    #[test]
    fn a_spectral_apply_graph_is_valid_and_ordered() {
        let (g, ids) = spectral_apply();
        let v = g.validate(catalog());
        assert!(v.is_ok(), "{:?}", v.errors);
        assert_eq!(v.order, ids.to_vec());
        assert!(v.warnings.is_empty());
    }

    #[test]
    fn ports_follow_the_process_definition() {
        let c = catalog();
        let mut g = Graph::new();
        let cases: [(NodeKind, Vec<PortType>, PortType); 7] = [
            (process("blur_avrg"), vec![PortType::Spectral], PortType::Spectral),
            (process("combine_mean_1"), vec![PortType::Spectral; 2], PortType::Spectral),
            (process("distort_interact_1"), vec![PortType::Audio; 2], PortType::Audio),
            (process("multiosc_multiosc_3"), vec![], PortType::Audio),
            (process("praat_generative_synthesis_percussive_image_sonification"), vec![], PortType::Audio),
            (process("distcut_distcut_1"), vec![PortType::Audio], PortType::AudioSet),
            (with_inlets("pulser_multi_1", 4), vec![PortType::Audio; 4], PortType::Audio),
        ];
        for (kind, inlets, outlet) in cases {
            let id = g.add(kind);
            let p = g.node(id).unwrap().ports(c).unwrap();
            assert_eq!(p, Ports::new(inlets, Some(outlet)), "{:?}", g.node(id).unwrap().kind);
        }
    }

    #[test]
    fn the_mixer_takes_as_many_inputs_as_it_is_given_and_crossfade_two() {
        let c = catalog();
        let mut g = Graph::new();
        let m = g.add(with_inlets(MIXER_KEY, 5));
        assert_eq!(g.node(m).unwrap().ports(c).unwrap().inlets.len(), 5);
        let x = g.add(process(CROSSFADE_KEY));
        assert_eq!(g.node(x).unwrap().ports(c).unwrap().inlets.len(), 2);
        let small = g.add(with_inlets(MIXER_KEY, 1));
        assert!(matches!(g.node(small).unwrap().ports(c), Err(GraphError::TooFewInlets { min: 2, got: 1, .. })));
    }

    #[test]
    fn grouped_processes_are_refused_for_now() {
        let c = catalog();
        let mut g = Graph::new();
        let id = g.add(process("repair_repair"));
        assert!(matches!(g.node(id).unwrap().ports(c), Err(GraphError::UnsupportedProcess { .. })));
    }

    #[test]
    fn curves_and_formants_have_their_own_ports() {
        use PortType::*;
        let c = catalog();
        let mut g = Graph::new();
        let t = g.add(process("repitch_smooth_1"));
        assert_eq!(g.node(t).unwrap().ports(c).unwrap(), Ports::new(vec![Curve], Some(Curve)));
        // Formants Put: audio plus the formant data its parameter names (required).
        let fp = g.add(process("formants_put_1"));
        let p = g.node(fp).unwrap().ports(c).unwrap();
        assert_eq!(p.inlets.last(), Some(&Formants));
        assert_eq!(p.optional.last(), Some(&false));
        let op = g.add(process("oneform_put_1"));
        assert_eq!(g.node(op).unwrap().ports(c).unwrap().inlets.last(), Some(&Snapshot));
        // Psow Stretch: audio plus an optional curve for its pitch-track parameter.
        let ps = g.add(process("psow_stretch"));
        let p = g.node(ps).unwrap().ports(c).unwrap();
        assert_eq!((p.inlets.clone(), p.optional.clone()), (vec![Audio, Curve], vec![false, true]));
        let ex = g.add(NodeKind::ExtractPitch);
        assert_eq!(g.node(ex).unwrap().ports(c).unwrap(), Ports::new(vec![Audio], Some(Curve)));
    }

    /// Formant data follows the analysis of the Put it feeds, through a Snapshot and through
    /// spectral processes before the Put; with no Put downstream it keeps the default.
    #[test]
    fn formant_data_takes_the_fft_settings_of_the_analysis_it_is_imposed_on() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let ex = g.add(NodeKind::ExtractFormants { mode: crate::model::cdp::pipeline::FormantExtractionMode::PitchWise(8) });
        let snap = g.add(NodeKind::FormantSnapshot { secs: 0.03 });
        g.connect(out(i), inp(ex, 0), c).unwrap();
        g.connect(out(ex), inp(snap, 0), c).unwrap();
        assert_eq!(g.formant_pvoc(ex), Ok(PvocSettings::default()));
        assert_eq!(g.formant_pvoc(snap), Ok(PvocSettings::default()));

        let a = g.add(analyse(512));
        let b = g.add(process("blur_avrg"));
        let op = g.add(process("oneform_put_1"));
        g.connect(out(i), inp(a, 0), c).unwrap();
        g.connect(out(a), inp(b, 0), c).unwrap();
        g.connect(out(b), inp(op, 0), c).unwrap();
        g.connect(out(snap), inp(op, 1), c).unwrap();
        let want = PvocSettings { points: 512, overlap: 3 };
        assert_eq!(g.formant_pvoc(snap), Ok(want));
        assert_eq!(g.formant_pvoc(ex), Ok(want), "through the Snapshot");

        // A second Put on the same snapshot, analysed at another size: both sizes, ascending.
        let a2 = g.add(analyse(1024));
        let op2 = g.add(process("oneform_put_2"));
        g.connect(out(i), inp(a2, 0), c).unwrap();
        g.connect(out(a2), inp(op2, 0), c).unwrap();
        g.connect(out(snap), inp(op2, 1), c).unwrap();
        assert_eq!(g.formant_pvoc(snap), Err(vec![512, 1024]));
        assert_eq!(g.formant_pvoc(ex), Err(vec![512, 1024]));
    }

    #[test]
    fn an_optional_curve_inlet_may_stay_empty_and_a_curve_reaches_an_output() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BufferId(1))));
        let ps = g.add(process("psow_stretch"));
        let o = g.add(NodeKind::Output(OutputDest::NewBuffer));
        g.connect(out(i), inp(ps, 0), c).unwrap();
        g.connect(out(ps), inp(o, 0), c).unwrap();
        assert!(g.validate(c).errors.is_empty(), "{:?}", g.validate(c).errors);
        let ex = g.add(NodeKind::ExtractPitch);
        let o2 = g.add(NodeKind::Output(OutputDest::NewBuffer));
        g.connect(out(i), inp(ex, 0), c).unwrap();
        g.connect(out(ex), inp(ps, 1), c).unwrap();
        g.connect(out(ex), inp(o2, 0), c).unwrap();
        assert!(g.validate(c).errors.is_empty(), "{:?}", g.validate(c).errors);
        // A set still runs per item through a pitch-curve process (its curve inlet isn't audio).
        let set = g.add(process("distcut_distcut_1"));
        let ps2 = g.add(process("psow_stretch"));
        let o3 = g.add(NodeKind::Output(OutputDest::NewBuffer));
        g.connect(out(i), inp(set, 0), c).unwrap();
        g.connect(out(set), inp(ps2, 0), c).unwrap();
        g.connect(out(ps2), inp(o3, 0), c).unwrap();
        assert!(g.validate(c).errors.is_empty(), "{:?}", g.validate(c).errors);
        // A curve can't go into an audio inlet of a process.
        let rev = g.add(process("distort_average"));
        let e = g.connect(out(ex), inp(rev, 0), c);
        assert!(e.is_err() || !g.validate(c).errors.is_empty());
    }

    #[test]
    fn connect_refuses_a_type_mismatch_a_taken_inlet_and_a_self_loop() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let blur = g.add(process("blur_avrg"));
        let o = g.add(NodeKind::Output(OutputDest::NewBuffer));
        assert!(matches!(g.connect(out(i), inp(blur, 0), c), Err(GraphError::TypeMismatch { .. })), "audio into spectral");
        g.connect(out(i), inp(o, 0), c).unwrap();
        let i2 = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        assert!(matches!(g.connect(out(i2), inp(o, 0), c), Err(GraphError::InletTaken { .. })));
        assert!(matches!(g.connect(out(blur), inp(blur, 0), c), Err(GraphError::SelfLoop { .. })));
        assert!(matches!(g.connect(out(i), inp(o, 1), c), Err(GraphError::NoSuchPort { outlet: false, .. })));
        assert!(matches!(g.connect(out(o), inp(blur, 0), c), Err(GraphError::NoSuchPort { outlet: true, .. })), "an Output has no outlet");
    }

    #[test]
    fn every_unconnected_inlet_is_reported() {
        let c = catalog();
        let mut g = Graph::new();
        let x = g.add(process("combine_mean_1"));
        let v = g.validate(c);
        let missing: Vec<_> = v.errors.iter().filter(|e| matches!(e, GraphError::MissingInput { .. })).collect();
        assert_eq!(missing.len(), 2);
        assert!(v.errors.iter().all(|e| e.node() == Some(x)));
    }

    #[test]
    fn a_cycle_is_reported_with_its_nodes() {
        let c = catalog();
        let mut g = Graph::new();
        let a = g.add(process("distort_interact_1")); // two audio inlets
        let b = g.add(analyse(1024));
        let r = g.add(NodeKind::Resynthesise);
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        g.connect(out(i), inp(a, 0), c).unwrap();
        g.connect(out(a), inp(b, 0), c).unwrap();
        g.connect(out(b), inp(r, 0), c).unwrap();
        g.connect(out(r), inp(a, 1), c).unwrap(); // back into a
        let v = g.validate(c);
        assert!(v.errors.contains(&GraphError::Cycle { nodes: vec![a, b, r] }), "{:?}", v.errors);
        assert_eq!(v.order, vec![i]);
    }

    #[test]
    fn a_render_ignores_errors_outside_its_part_of_the_graph() {
        let c = catalog();
        let (mut g, ids) = spectral_apply();
        let stray = g.add(process("combine_mean_1")); // half-built, elsewhere on the canvas
        let v = g.validate(c);
        assert!(!v.is_ok());
        let part = g.upstream(&[ids[4]]);
        assert_eq!(part.len(), 5);
        assert!(!part.contains(&stray));
        assert_eq!(v.errors_within(&part).count(), 0);
    }

    #[test]
    fn a_set_runs_through_single_input_nodes_and_ends_at_an_output_or_mixer() {
        let c = catalog();
        let airwindows = c.processes.iter().find(|p| p.key.starts_with("airwindows_")).unwrap().key.clone();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let cut = g.add(process("distcut_distcut_1"));
        let per_item = g.add(process(&airwindows));
        let mix = g.add(with_inlets(MIXER_KEY, 2));
        let o_items = g.add(NodeKind::Output(OutputDest::NewBuffer));
        let o_mix = g.add(NodeKind::Output(OutputDest::ReplaceSelection(BUF)));
        g.connect(out(i), inp(cut, 0), c).unwrap();
        g.connect(out(cut), inp(per_item, 0), c).unwrap(); // runs once per item
        g.connect(out(per_item), inp(o_items, 0), c).unwrap(); // one new buffer per item
        g.connect(out(per_item), inp(mix, 0), c).unwrap(); // the Mixer gathers the set
        g.connect(out(i), inp(mix, 1), c).unwrap();
        g.connect(out(mix), inp(o_mix, 0), c).unwrap(); // one result again: fine for a selection
        let v = g.validate(c);
        assert!(v.is_ok(), "{:?}", v.errors);
        assert_eq!(v.outlet_types[&per_item], PortType::AudioSet);
        assert_eq!(v.outlet_types[&mix], PortType::Audio);
    }

    #[test]
    fn a_set_from_a_per_item_node_cannot_enter_a_two_input_node() {
        let c = catalog();
        let airwindows = c.processes.iter().find(|p| p.key.starts_with("airwindows_")).unwrap().key.clone();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let cut = g.add(process("distcut_distcut_1"));
        let per_item = g.add(process(&airwindows));
        let two = g.add(process("distort_interact_1"));
        g.connect(out(i), inp(cut, 0), c).unwrap();
        g.connect(out(cut), inp(per_item, 0), c).unwrap();
        g.connect(out(per_item), inp(two, 0), c).unwrap(); // declared Audio, so allowed locally
        g.connect(out(i), inp(two, 1), c).unwrap();
        let v = g.validate(c);
        assert!(v.errors.iter().any(|e| matches!(e, GraphError::TypeMismatch { from: PortType::AudioSet, .. })), "{:?}", v.errors);
    }

    #[test]
    fn a_set_cannot_replace_a_selection_or_enter_a_two_input_node() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let cut = g.add(process("distcut_distcut_1"));
        let o = g.add(NodeKind::Output(OutputDest::ReplaceSelection(BUF)));
        let two = g.add(process("distort_interact_1"));
        g.connect(out(i), inp(cut, 0), c).unwrap();
        assert!(matches!(g.connect(out(cut), inp(two, 0), c), Err(GraphError::TypeMismatch { .. })));
        g.connect(out(cut), inp(o, 0), c).unwrap(); // allowed locally, refused by validation
        let v = g.validate(c);
        assert!(v.errors.contains(&GraphError::SetIntoSelection { node: o }), "{:?}", v.errors);
    }

    #[test]
    fn two_spectral_inputs_must_share_fft_settings() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let a1 = g.add(analyse(1024));
        let a2 = g.add(analyse(2048));
        let blur = g.add(process("blur_avrg"));
        let comb = g.add(process("combine_mean_1"));
        g.connect(out(i), inp(a1, 0), c).unwrap();
        g.connect(out(i), inp(a2, 0), c).unwrap();
        g.connect(out(a2), inp(blur, 0), c).unwrap(); // settings carried through blur
        g.connect(out(a1), inp(comb, 0), c).unwrap();
        g.connect(out(blur), inp(comb, 1), c).unwrap();
        let v = g.validate(c);
        assert!(v.errors.iter().any(|e| matches!(e, GraphError::SpectralSettingsDiffer { node, .. } if *node == comb)), "{:?}", v.errors);
    }

    #[test]
    fn dual_spectral_output_into_a_spectral_process_warns_but_does_not_block() {
        let c = catalog();
        let mut g = Graph::new();
        let i = g.add(NodeKind::Input(InputSource::WholeBuffer(BUF)));
        let a1 = g.add(analyse(1024));
        let a2 = g.add(analyse(1024));
        let comb = g.add(process("combine_mean_1"));
        let blur = g.add(process("blur_avrg"));
        let r = g.add(NodeKind::Resynthesise);
        let o = g.add(NodeKind::Output(OutputDest::NewBuffer));
        for (f, t) in [(i, a1), (i, a2), (comb, blur), (blur, r), (r, o)] {
            g.connect(out(f), inp(t, 0), c).unwrap();
        }
        g.connect(out(a1), inp(comb, 0), c).unwrap();
        g.connect(out(a2), inp(comb, 1), c).unwrap();
        let v = g.validate(c);
        assert!(v.is_ok(), "{:?}", v.errors);
        assert_eq!(v.warnings.len(), 1);
        assert!(matches!(v.warnings[0], GraphWarning::DualSpectralIntoSpectral { edge } if edge.from.node == comb && edge.to.node == blur));
    }

    #[test]
    fn bypass_is_refused_where_types_differ() {
        let c = catalog();
        let (mut g, [_, a, b, r, _]) = spectral_apply();
        g.node_mut(b).unwrap().bypass = true; // spectral in, spectral out: fine
        assert!(g.validate(c).is_ok());
        g.node_mut(a).unwrap().bypass = true;
        g.node_mut(r).unwrap().bypass = true;
        let errs = g.validate(c).errors;
        assert!(errs.contains(&GraphError::BypassNotPossible { node: a }));
        assert!(errs.contains(&GraphError::BypassNotPossible { node: r }));
    }

    #[test]
    fn removing_a_node_removes_its_cables_and_ids_are_not_reused() {
        let c = catalog();
        let (mut g, [_, a, b, _, _]) = spectral_apply();
        g.remove(b);
        assert!(g.edges().iter().all(|e| e.from.node != b && e.to.node != b));
        let new = g.add(process("blur_avrg"));
        assert!(new > b);
        let v = g.validate(c);
        assert!(v.errors.contains(&GraphError::MissingInput { inlet: inp(new, 0) }));
        let _ = a;
    }
}
