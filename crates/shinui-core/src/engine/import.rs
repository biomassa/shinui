//! tui-wave chains as node-window patches (M3 slice 4). A chain runs its steps in order, with
//! branches feeding two-input, variadic and combiner steps; tui-wave analysed and resynthesised
//! spectral steps implicitly. A patch makes that explicit, following tui-wave's own run rules
//! (reference `ui/app.rs` `start_chain_run` and on):
//!
//! - a run of adjacent `ana → ana` steps shares one Analyse before it and one Resynthesise after
//!   it (one merged job there), cut after a member a `From` branch reads; a lone spectral step
//!   gets its own pair; a `dual_ana` step gets an Analyse on each input. FFT 1024 × 3 always
//!   (`PvocSettings::default()`, all tui-wave ever used in chains);
//! - a two-input step reads the signal arriving at it, then `branches[0]`; a variadic step the
//!   arriving signal, then every branch; a native combiner (Mixer, Crossfade) only its branches;
//! - a `Tap` branch starts from the audio arriving at its step, a `Buffer` branch from its own
//!   Input (unassigned: the pick was never saved), a `From(path)` branch from that step's or
//!   branch's finished (audio) output; a branch whose first step generates needs no source;
//! - a generator step takes no input; the chain's output setting chooses the Output, a new
//!   buffer forced when a top-level step generates or declares `output_new_buffer`.
//!
//! Envelope references keep their names and the chain's bank comes along as the patch's bank; the
//! window turns each bank curve into an Envelope module cabled into the settings using it.

use std::collections::{HashMap, HashSet};

use crate::engine::patch::{Patch, PatchDest, PatchEdge, PatchKind, PatchNode, PatchSource};
use crate::model::cdp::chain::{BranchSource, CdpChain, ChainOutput, ChainStep, Path, PathSeg};
use crate::model::cdp::def::{Category, IoKind, ProcessDef};
use crate::model::cdp::native::{CROSSFADE_KEY, MIXER_KEY};
use crate::model::cdp::pipeline::PvocSettings;
use crate::model::cdp::CdpCatalog;

/// The main Input's id in an imported patch (the window points it at the active file).
pub const MAIN_INPUT: u32 = 1;

struct Builder<'a> {
    catalog: &'a CdpCatalog,
    nodes: Vec<PatchNode>,
    rows: HashMap<u32, u32>,
    edges: Vec<PatchEdge>,
    next_row: u32,
    /// The audio node holding each step's or branch's finished output.
    outputs: HashMap<Path, u32>,
    /// Paths some `From` branch reads (a spectral run ends at them).
    read_later: HashSet<Path>,
}

impl Builder<'_> {
    fn add(&mut self, kind: PatchKind, row: u32) -> u32 {
        let id = self.nodes.len() as u32 + 1;
        self.nodes.push(PatchNode { id, kind, bypass: false, pos: (0.0, 0.0) });
        self.rows.insert(id, row);
        id
    }
    fn wire(&mut self, from: Option<u32>, to: u32, inlet: u8) {
        if let Some(from) = from {
            self.edges.push(PatchEdge { from, to, inlet });
        }
    }
    fn analyse(&mut self, from: Option<u32>, row: u32) -> u32 {
        let pv = PvocSettings::default();
        let a = self.add(PatchKind::Analyse { points: pv.points, overlap: pv.overlap }, row);
        self.wire(from, a, 0);
        a
    }
    fn resynthesise(&mut self, from: u32, row: u32) -> u32 {
        let r = self.add(PatchKind::Resynthesise, row);
        self.wire(Some(from), r, 0);
        r
    }
    fn def(&self, key: &str) -> Option<&ProcessDef> {
        self.catalog.processes.iter().find(|d| d.key == key)
    }
    fn process(&mut self, step: &ChainStep, inlets: Option<u8>, row: u32) -> u32 {
        self.add(PatchKind::Process { key: step.process_key.clone(), values: step.values.clone(), seed: None, inlets, photo: None }, row)
    }
    fn is_run_member(&self, step: &ChainStep) -> bool {
        self.def(&step.process_key).is_some_and(|d| d.input == IoKind::Ana && d.output == IoKind::Ana)
    }

    /// Lays out `steps` (the spine or one branch) from `cur`, the audio arriving; returns the
    /// audio node at its end.
    fn walk(&mut self, steps: &[ChainStep], prefix: &Path, mut cur: Option<u32>, row: u32) -> Option<u32> {
        let mut i = 0;
        while i < steps.len() {
            let path = [prefix.as_slice(), &[PathSeg::Step(i)]].concat();
            if self.is_run_member(&steps[i]) {
                // A run of adjacent ana → ana steps: one Analyse, the steps, one Resynthesise.
                let mut prev = self.analyse(cur, row);
                let mut j = i;
                let mut last_path = path.clone();
                while j < steps.len() && self.is_run_member(&steps[j]) {
                    let p = [prefix.as_slice(), &[PathSeg::Step(j)]].concat();
                    let node = self.process(&steps[j], None, row);
                    self.wire(Some(prev), node, 0);
                    prev = node;
                    last_path = p.clone();
                    j += 1;
                    if self.read_later.contains(&p) {
                        break;
                    }
                }
                let r = self.resynthesise(prev, row);
                self.outputs.insert(last_path, r);
                cur = Some(r);
                i = j;
                continue;
            }
            let step = &steps[i];
            let def = self.def(&step.process_key).cloned();
            // Branches first, each on its own row, in order.
            let mut legs: Vec<Option<u32>> = Vec::new();
            for (b, branch) in step.branches.iter().enumerate() {
                let bpath = [path.as_slice(), &[PathSeg::Branch(b)]].concat();
                let generates = branch.steps.first().and_then(|s| self.def(&s.process_key)).is_some_and(|d| d.generates());
                let brow = self.next_row;
                self.next_row += 1;
                let source = if generates {
                    None
                } else {
                    match &branch.source {
                        BranchSource::Tap => cur,
                        BranchSource::Buffer => Some(self.add(PatchKind::Input { source: PatchSource::Unassigned }, brow)),
                        BranchSource::From(p) => self.outputs.get(p).copied(),
                    }
                };
                let out = self.walk(&branch.steps, &bpath, source, brow);
                if let Some(o) = out {
                    self.outputs.insert(bpath, o);
                }
                legs.push(out);
            }
            let input = def.as_ref().map(|d| d.input).unwrap_or(IoKind::Wav);
            let native = def.as_ref().is_some_and(|d| d.category == Category::Native) || step.process_key == MIXER_KEY || step.process_key == CROSSFADE_KEY;
            let node = if native {
                // A combiner reads only its branches.
                let inlets = (step.process_key == MIXER_KEY).then_some(legs.len().max(2) as u8);
                let n = self.process(step, inlets, row);
                for (k, leg) in legs.iter().enumerate() {
                    self.wire(*leg, n, k as u8);
                }
                n
            } else {
                match input {
                    IoKind::None => self.process(step, None, row),
                    IoKind::DualAna => {
                        let a1 = self.analyse(cur, row);
                        let a2 = self.analyse(legs.first().copied().flatten(), row);
                        let n = self.process(step, None, row);
                        self.wire(Some(a1), n, 0);
                        self.wire(Some(a2), n, 1);
                        self.resynthesise(n, row)
                    }
                    IoKind::DualWav => {
                        let n = self.process(step, None, row);
                        self.wire(cur, n, 0);
                        self.wire(legs.first().copied().flatten(), n, 1);
                        n
                    }
                    IoKind::VariadicWav => {
                        let n = self.process(step, Some(1 + legs.len() as u8), row);
                        self.wire(cur, n, 0);
                        for (k, leg) in legs.iter().enumerate() {
                            self.wire(*leg, n, k as u8 + 1);
                        }
                        n
                    }
                    IoKind::Ana => {
                        // A lone spectral step (not ana → ana): its own pair.
                        let a = self.analyse(cur, row);
                        let n = self.process(step, None, row);
                        self.wire(Some(a), n, 0);
                        self.resynthesise(n, row)
                    }
                    _ => {
                        let n = self.process(step, None, row);
                        self.wire(cur, n, 0);
                        n
                    }
                }
            };
            self.outputs.insert(path, node);
            cur = Some(node);
            i += 1;
        }
        cur
    }
}

fn collect_from(steps: &[ChainStep], into: &mut HashSet<Path>) {
    for s in steps {
        for b in &s.branches {
            if let BranchSource::From(p) = &b.source {
                into.insert(p.clone());
            }
            collect_from(&b.steps, into);
        }
    }
}

/// A chain as a patch: main Input (id [`MAIN_INPUT`], unassigned — the window points it at the
/// active file) unless the chain starts by generating, the steps with explicit spectral
/// conversion, the Output; laid out left to right, branches on rows below.
pub fn chain_to_patch(chain: &CdpChain, catalog: &CdpCatalog) -> Patch {
    let mut chain = chain.clone();
    chain.migrate_legacy();
    chain.normalize_branches(catalog);
    let mut b = Builder { catalog, nodes: Vec::new(), rows: HashMap::new(), edges: Vec::new(), next_row: 1, outputs: HashMap::new(), read_later: HashSet::new() };
    collect_from(&chain.steps, &mut b.read_later);
    let def_of = |s: &ChainStep| catalog.processes.iter().find(|d| d.key == s.process_key);
    let starts_generating = chain.steps.first().and_then(def_of).is_some_and(|d| d.generates());
    let input = (!starts_generating).then(|| b.add(PatchKind::Input { source: PatchSource::Unassigned }, 0));
    let end = b.walk(&chain.steps, &Vec::new(), input, 0);
    let forced = chain.steps.iter().filter_map(def_of).any(|d| d.generates() || d.output_new_buffer);
    let dest = if chain.output == ChainOutput::NewBuffer || forced { PatchDest::NewBuffer } else { PatchDest::ReplaceSelection { buffer: 0 } };
    let out = b.add(PatchKind::Output { dest, length: Default::default() }, 0);
    b.wire(end, out, 0);

    // Columns by depth (longest path from a source), rows as assigned.
    let mut depth: HashMap<u32, u32> = HashMap::new();
    for _ in 0..b.nodes.len() {
        for e in &b.edges {
            let d = depth.get(&e.from).copied().unwrap_or(0) + 1;
            if depth.get(&e.to).is_none_or(|&x| x < d) {
                depth.insert(e.to, d);
            }
        }
    }
    for n in &mut b.nodes {
        let col = depth.get(&n.id).copied().unwrap_or(0);
        let row = b.rows.get(&n.id).copied().unwrap_or(0);
        n.pos = (60.0 + col as f32 * 300.0, 80.0 + row as f32 * 480.0);
    }
    Patch { nodes: b.nodes, edges: b.edges, envelopes: chain.bank.clone(), variation: None }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::graph::{GraphError, NodeId};
    use crate::model::cdp::chain::Branch;
    use crate::model::cdp::def::ParamValue;
    use std::sync::{Arc, OnceLock};

    fn catalog() -> Arc<CdpCatalog> {
        static CAT: OnceLock<Arc<CdpCatalog>> = OnceLock::new();
        Arc::clone(CAT.get_or_init(|| Arc::new(CdpCatalog::load(None).0)))
    }

    fn key(cat: &CdpCatalog, input: IoKind, output: IoKind) -> String {
        cat.processes.iter().find(|d| d.input == input && d.output == output && d.category != Category::Native).unwrap().key.clone()
    }

    fn kinds(p: &Patch) -> Vec<&'static str> {
        p.nodes
            .iter()
            .map(|n| match &n.kind {
                PatchKind::Input { .. } => "in",
                PatchKind::Output { .. } => "out",
                PatchKind::Analyse { .. } => "ana",
                PatchKind::Resynthesise => "syn",
                PatchKind::Process { .. } => "p",
                PatchKind::ExtractPitch | PatchKind::ExtractFormants { .. } | PatchKind::FormantSnapshot { .. } => "data",
            })
            .collect()
    }

    #[test]
    fn adjacent_spectral_steps_share_one_analysis() {
        let cat = catalog();
        let spec = key(&cat, IoKind::Ana, IoKind::Ana);
        let wav = key(&cat, IoKind::Wav, IoKind::Wav);
        let mut chain = CdpChain::new("t");
        chain.steps = vec![ChainStep::new(&wav, vec![]), ChainStep::new(&spec, vec![]), ChainStep::new(&spec, vec![]), ChainStep::new(&wav, vec![])];
        let p = chain_to_patch(&chain, &cat);
        assert_eq!(kinds(&p), vec!["in", "p", "ana", "p", "p", "syn", "p", "out"]);
        let (g, problems) = p.to_graph(cat.as_ref());
        assert!(problems.is_empty(), "{problems:?}");
        let v = g.validate(cat.as_ref());
        assert!(v.errors.iter().all(|e| !matches!(e, GraphError::TypeMismatch { .. })), "{:?}", v.errors);
    }

    #[test]
    fn a_two_input_step_reads_its_branch_second() {
        let cat = catalog();
        let dual = key(&cat, IoKind::DualWav, IoKind::Wav);
        let mut chain = CdpChain::new("t");
        let mut step = ChainStep::new(&dual, vec![]);
        step.branches = vec![Branch::buffer()];
        chain.steps = vec![step];
        let p = chain_to_patch(&chain, &cat);
        // Main input → inlet 0, the branch's own (unassigned) Input → inlet 1.
        let proc_id = p.nodes.iter().find(|n| matches!(n.kind, PatchKind::Process { .. })).unwrap().id;
        let into: Vec<(u32, u8)> = p.edges.iter().filter(|e| e.to == proc_id).map(|e| (e.from, e.inlet)).collect();
        assert!(into.contains(&(MAIN_INPUT, 0)));
        assert!(into.iter().any(|&(f, i)| f != MAIN_INPUT && i == 1));
    }

    #[test]
    fn a_mixer_reads_only_its_branches() {
        let cat = catalog();
        let wav = key(&cat, IoKind::Wav, IoKind::Wav);
        let mut chain = CdpChain::new("t");
        let mut mix = ChainStep::new(MIXER_KEY, vec![ParamValue::Toggle(true), ParamValue::Number(-0.1)]);
        let mut leg = Branch::tap();
        leg.steps = vec![ChainStep::new(&wav, vec![])];
        mix.branches = vec![Branch::tap(), leg];
        chain.steps = vec![mix];
        let p = chain_to_patch(&chain, &cat);
        let m = p.nodes.iter().find(|n| matches!(&n.kind, PatchKind::Process { key, .. } if key == MIXER_KEY)).unwrap();
        let mut ins: Vec<u8> = p.edges.iter().filter(|e| e.to == m.id).map(|e| e.inlet).collect();
        ins.sort();
        assert_eq!(ins, vec![0, 1]);
        // The dry tap is the main Input itself.
        assert!(p.edges.iter().any(|e| e.from == MAIN_INPUT && e.to == m.id && e.inlet == 0));
        assert!(matches!(&m.kind, PatchKind::Process { inlets: Some(2), .. }));
        let _ = NodeId(0);
    }

    #[test]
    fn the_shipped_vector_chains_import_as_valid_graphs() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/vector-chain-presets");
        let chains = crate::model::cdp::chain_preset::list_chains_in(&dir);
        assert!(chains.len() >= 13, "found {}", chains.len());
        let cat = catalog();
        for chain in &chains {
            let p = chain_to_patch(chain, &cat);
            let (g, problems) = p.to_graph(cat.as_ref());
            assert!(problems.is_empty(), "{}: {problems:?}", chain.name);
            let v = g.validate(cat.as_ref());
            // The main Input is unassigned here; anything else is a wiring mistake.
            let real: Vec<_> = v.errors.iter().filter(|e| !matches!(e, GraphError::MissingInput { .. })).collect();
            assert!(real.is_empty(), "{}: {real:?}", chain.name);
        }
    }
}
