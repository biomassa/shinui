//! The node cache: keys, the on-disk store, and the in-memory store.
//!
//! See `docs/executor-design.md` §6.
//!
//! **Keys.** A node's key hashes everything that can change its output: an engine version, the
//! process and the catalog it came from, the external program's identity, the parameter values
//! (envelopes as their normalized curves), the seed, file inputs, FFT settings, and the keys of
//! its input nodes. So a key changes exactly when the output can, and everything downstream
//! changes with it. An Input node's key is the content hash of its audio
//! ([`hash_audio`]), so undo back to the same audio, or a restart, still finds the cache.
//!
//! Hashing is XXH3-128: not cryptographic, but a cache is not an adversary, and at 128 bits an
//! accidental collision is negligible. It hashes audio at memory speed, which matters because
//! every render hashes its input selection.
//!
//! **Disk.** One folder per key under the cache root, written into a staging folder first and
//! renamed into place when complete, so a crash never leaves half a result under a real key.
//! There is no index file to corrupt: sizes and last-use times are read from the folders on
//! open. Least recently used entries are evicted down to the size limit, except pinned ones
//! (entries a running job is reading).
//!
//! **Memory.** [`MemoryLru`] keeps recently used values within a byte budget.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use xxhash_rust::xxh3::Xxh3;

use crate::engine::graph::{Graph, InputSource, NodeId, NodeKind, Validation};
use crate::engine::graph::ProcessLookup;
use crate::model::cdp::def::{Backend, ParamValue};

/// Changes whenever shinui's own processing changes in a way that changes results (the
/// Airwindows build, the Praat script rewrites, native DSP, how values are passed). Bumping it
/// makes every cached result a miss.
pub const ENGINE_VERSION: &str = "shinui-engine-1";

/// Default size limit of the disk cache: 10 GB.
pub const DEFAULT_DISK_LIMIT: u64 = 10 * 1024 * 1024 * 1024;
/// Default budget of the in-memory cache: 2 GB.
pub const DEFAULT_MEMORY_LIMIT: u64 = 2 * 1024 * 1024 * 1024;

// ---------------------------------------------------------------------------------------- keys

/// A 128-bit cache key, written as 32 hex digits (also the folder name on disk).
#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct CacheKey(pub u128);

impl fmt::Display for CacheKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{:032x}", self.0)
    }
}

impl fmt::Debug for CacheKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "CacheKey({self})")
    }
}

impl CacheKey {
    pub fn parse(hex: &str) -> Option<Self> {
        (hex.len() == 32).then(|| u128::from_str_radix(hex, 16).ok().map(CacheKey)).flatten()
    }
}

/// Builds a key from typed fields. Every field is tagged and length-prefixed, so two different
/// sequences of fields can't produce the same byte stream.
pub struct KeyHasher(Xxh3);

impl Default for KeyHasher {
    fn default() -> Self {
        Self::new()
    }
}

impl KeyHasher {
    pub fn new() -> Self {
        Self(Xxh3::new())
    }

    fn tag(&mut self, t: u8) {
        self.0.update(&[t]);
    }

    pub fn str(&mut self, s: &str) -> &mut Self {
        self.tag(b's');
        self.0.update(&(s.len() as u64).to_le_bytes());
        self.0.update(s.as_bytes());
        self
    }

    pub fn u64(&mut self, v: u64) -> &mut Self {
        self.tag(b'u');
        self.0.update(&v.to_le_bytes());
        self
    }

    pub fn f64(&mut self, v: f64) -> &mut Self {
        self.tag(b'f');
        self.0.update(&v.to_bits().to_le_bytes());
        self
    }

    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.tag(b'b');
        self.0.update(&(b.len() as u64).to_le_bytes());
        self.0.update(b);
        self
    }

    pub fn key(&mut self, k: CacheKey) -> &mut Self {
        self.tag(b'k');
        self.0.update(&k.0.to_le_bytes());
        self
    }

    pub fn opt_key(&mut self, k: Option<CacheKey>) -> &mut Self {
        match k {
            Some(k) => self.key(k),
            None => {
                self.tag(b'-');
                self
            }
        }
    }

    pub fn finish(&self) -> CacheKey {
        CacheKey(self.0.digest128())
    }
}

/// The content identity of a stretch of audio: its samples in `range` (frames), its sample rate,
/// its channel count and the head/tail marks inside the range (rebased to its start).
pub fn hash_audio(channels: &[Vec<f32>], range: (usize, usize), sample_rate: u32, head_tail_marks: &[usize]) -> CacheKey {
    let mut h = KeyHasher::new();
    h.str("audio").u64(u64::from(sample_rate)).u64(channels.len() as u64);
    let (start, end) = range;
    h.u64((end.saturating_sub(start)) as u64);
    let mut buf = Vec::with_capacity(64 * 1024);
    for ch in channels {
        let end = end.min(ch.len());
        let start = start.min(end);
        h.tag(b'c');
        for chunk in ch[start..end].chunks(16 * 1024) {
            buf.clear();
            for s in chunk {
                buf.extend_from_slice(&s.to_bits().to_le_bytes());
            }
            h.0.update(&buf);
        }
    }
    h.tag(b'm');
    for &m in head_tail_marks.iter().filter(|&&m| m >= start && m < end) {
        h.u64((m - start) as u64);
    }
    h.finish()
}

/// What the key computation needs from outside the graph.
pub struct KeyContext<'a> {
    /// A fingerprint of the loaded catalogs (definitions change what a key means).
    pub catalog_fingerprint: u128,
    /// The identity of each backend's external program: CDP binaries, the Praat version, the
    /// praatAudioTools commit. Empty for built-in backends.
    pub program_identity: &'a dyn Fn(Backend) -> String,
    /// The content key of an Input node's audio, or `None` if it can't be read (no such buffer,
    /// an unassigned input). A node without a key can't be cached, and neither can anything
    /// downstream of it.
    pub input_identity: &'a dyn Fn(&InputSource) -> Option<CacheKey>,
    /// A file input's identity (for example path + size + modified time), `None` if missing.
    pub file_identity: &'a dyn Fn(&Path) -> Option<String>,
}

/// Keys every node that can be keyed, in run order. Output nodes have no result and get no key.
/// A bypassed node passes its first input through, so it takes that input's key and shares its
/// cache entry.
pub fn compute_keys(
    graph: &Graph,
    validation: &Validation,
    lookup: &dyn ProcessLookup,
    ctx: &KeyContext<'_>,
) -> HashMap<NodeId, CacheKey> {
    let mut keys: HashMap<NodeId, CacheKey> = HashMap::new();
    for &id in &validation.order {
        let Some(node) = graph.node(id) else { continue };
        // Input keys in inlet order; a missing one means this node can't be keyed.
        let mut inlets: Vec<(u8, CacheKey)> = Vec::new();
        let mut complete = true;
        for e in graph.edges().iter().filter(|e| e.to.node == id) {
            match keys.get(&e.from.node) {
                Some(&k) => inlets.push((e.to.port, k)),
                None => complete = false,
            }
        }
        // A node with an empty inlet can't run, so it has no result to key.
        let ports = node.ports(lookup).ok();
        let needed = ports.as_ref().map_or(0, |p| p.optional.iter().filter(|o| !**o).count());
        let has_optional = ports.as_ref().is_some_and(|p| p.optional.iter().any(|o| *o));
        if !complete || inlets.len() < needed {
            continue;
        }
        inlets.sort_by_key(|(port, _)| *port);

        if node.bypass {
            if let Some(&(_, k)) = inlets.first() {
                keys.insert(id, k);
            }
            continue;
        }

        let mut h = KeyHasher::new();
        h.str(ENGINE_VERSION);
        match &node.kind {
            NodeKind::Output(_) => continue,
            NodeKind::Input(src) => {
                let Some(k) = (ctx.input_identity)(src) else { continue };
                // The content alone: the same audio from a buffer or a file is the same input.
                keys.insert(id, k);
                continue;
            }
            NodeKind::Analyse { pvoc } => {
                h.str("analyse").u64(u64::from(pvoc.points)).u64(u64::from(pvoc.overlap));
                h.str(&(ctx.program_identity)(Backend::Cdp));
            }
            NodeKind::PadSilence { specs } => {
                h.str("pad_silence");
                for l in specs {
                    match l {
                        crate::engine::graph::OutputLength::Source => h.str("source"),
                        crate::engine::graph::OutputLength::Plus(n) => h.str("plus").f64(*n),
                        crate::engine::graph::OutputLength::Exactly(n) => h.str("exactly").f64(*n),
                    };
                }
            }
            NodeKind::Resynthesise => {
                h.str("resynthesise");
                h.str(&(ctx.program_identity)(Backend::Cdp));
            }
            NodeKind::ExtractPitch => {
                h.str("extract_pitch");
                h.str(&(ctx.program_identity)(Backend::Cdp));
            }
            NodeKind::ExtractFormants { mode } => {
                h.str("extract_formants").str(&format!("{mode:?}"));
                hash_formant_pvoc(&mut h, &graph.formant_pvoc(id));
                h.str(&(ctx.program_identity)(Backend::Cdp));
            }
            NodeKind::FormantSnapshot { secs } => {
                h.str("formant_snapshot").f64(*secs);
                hash_formant_pvoc(&mut h, &graph.formant_pvoc(id));
                h.str(&(ctx.program_identity)(Backend::Cdp));
            }
            NodeKind::Process(p) => {
                let Some(def) = lookup.process(&p.key) else { continue };
                h.str("process").str(&p.key);
                h.bytes(&ctx.catalog_fingerprint.to_le_bytes());
                h.str(&(ctx.program_identity)(def.backend()));
                h.u64(p.values.len() as u64);
                for v in &p.values {
                    hash_value(&mut h, v, graph);
                }
                match p.seed {
                    Some(s) => h.str("seed").u64(s),
                    None => h.str("noseed"),
                };
                h.u64(p.inlets.map_or(0, u64::from) );
                match &p.files.photo {
                    Some(path) => match (ctx.file_identity)(path) {
                        Some(id) => h.str("photo").str(&id),
                        None => continue, // the file is missing: nothing to key
                    },
                    None => h.str("nophoto"),
                };
            }
        }
        h.u64(inlets.len() as u64);
        for (port, k) in &inlets {
            // With an optional inlet, which inlet a key came in on matters.
            if has_optional {
                h.u64(u64::from(*port));
            }
            h.key(*k);
        }
        keys.insert(id, h.finish());
    }
    keys
}

/// One parameter value. Envelope references are replaced by the normalized curve they point at,
/// so renaming an envelope doesn't change a key but editing its shape does.
/// A formant node's FFT settings (`Graph::formant_pvoc`), or the sizes that disagree.
fn hash_formant_pvoc(h: &mut KeyHasher, pvoc: &Result<crate::model::cdp::pipeline::PvocSettings, Vec<u32>>) {
    match pvoc {
        Ok(p) => {
            h.str("pvoc").u64(u64::from(p.points)).u64(u64::from(p.overlap));
        }
        Err(sizes) => {
            h.str("fft_mismatch");
            for s in sizes {
                h.u64(u64::from(*s));
            }
        }
    }
}

fn hash_value(h: &mut KeyHasher, v: &ParamValue, graph: &Graph) {
    match v {
        ParamValue::EnvelopeRef(r) => {
            h.str("env").f64(r.min).f64(r.max).u64(u64::from(r.invert));
            match graph.envelopes.get(&r.name) {
                Some(env) => {
                    h.u64(env.points.len() as u64);
                    for &(x, y) in &env.points {
                        h.f64(x).f64(y);
                    }
                }
                None => {
                    h.str("missing").str(&r.name);
                }
            }
        }
        // Debug output of these types is deterministic (no maps; floats print their shortest
        // exact form). If a Rust release ever changed it, keys would only miss, never collide.
        other => {
            h.str(&format!("{other:?}"));
        }
    }
}

// ---------------------------------------------------------------------------------------- disk

const STAGING_DIR: &str = ".staging";
const STAMP: &str = ".used";

#[derive(Debug, Clone, Copy)]
struct DiskEntry {
    bytes: u64,
    /// Nanoseconds since the epoch, made strictly increasing within a session.
    last_used: u128,
}

/// The on-disk node cache.
pub struct DiskCache {
    root: PathBuf,
    limit: u64,
    entries: HashMap<CacheKey, DiskEntry>,
    pins: HashMap<CacheKey, usize>,
    clock: u128,
    staged: u64,
}

impl DiskCache {
    /// Opens (or creates) the cache at `root`, reading what is already there and removing any
    /// staging folders a crash left behind.
    pub fn open(root: impl Into<PathBuf>, limit: u64) -> io::Result<Self> {
        let root = root.into();
        fs::create_dir_all(&root)?;
        let _ = fs::remove_dir_all(root.join(STAGING_DIR));
        let mut entries = HashMap::new();
        let mut clock = 0;
        for item in fs::read_dir(&root)? {
            let item = item?;
            let name = item.file_name();
            let Some(key) = name.to_str().and_then(CacheKey::parse) else { continue };
            let dir = item.path();
            if !dir.is_dir() {
                continue;
            }
            let last_used = fs::metadata(dir.join(STAMP))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            clock = clock.max(last_used);
            entries.insert(key, DiskEntry { bytes: dir_size(&dir)?, last_used });
        }
        Ok(Self { root, limit, entries, pins: HashMap::new(), clock, staged: 0 })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Bytes in use and the limit.
    pub fn usage(&self) -> (u64, u64) {
        (self.entries.values().map(|e| e.bytes).sum(), self.limit)
    }

    pub fn contains(&self, key: CacheKey) -> bool {
        self.entries.contains_key(&key)
    }

    /// The folder holding `key`'s result, marking it as just used. `None` on a miss.
    pub fn lookup(&mut self, key: CacheKey) -> Option<PathBuf> {
        let now = self.tick();
        let entry = self.entries.get_mut(&key)?;
        entry.last_used = now;
        let dir = self.root.join(key.to_string());
        touch(&dir.join(STAMP));
        Some(dir)
    }

    /// A fresh, empty folder to write `key`'s result into before [`DiskCache::commit`].
    pub fn stage(&mut self, key: CacheKey) -> io::Result<PathBuf> {
        self.staged += 1;
        let dir = self.root.join(STAGING_DIR).join(format!("{key}-{}-{}", std::process::id(), self.staged));
        fs::create_dir_all(&dir)?;
        Ok(dir)
    }

    /// Moves a complete staging folder into place as `key`'s result and evicts down to the limit.
    /// If `key` is already cached (another job finished first), the staging folder is discarded
    /// and the existing entry is returned.
    pub fn commit(&mut self, key: CacheKey, staging: &Path) -> io::Result<PathBuf> {
        let dest = self.root.join(key.to_string());
        if self.entries.contains_key(&key) {
            let _ = fs::remove_dir_all(staging);
            return Ok(self.lookup(key).unwrap_or(dest));
        }
        fs::write(staging.join(STAMP), b"")?;
        let bytes = dir_size(staging)?;
        fs::rename(staging, &dest)?;
        let now = self.tick();
        self.entries.insert(key, DiskEntry { bytes, last_used: now });
        touch(&dest.join(STAMP));
        self.evict_to_limit();
        Ok(dest)
    }

    /// Protects `key` from eviction while a job reads it. Pins nest.
    pub fn pin(&mut self, key: CacheKey) {
        *self.pins.entry(key).or_default() += 1;
    }

    pub fn unpin(&mut self, key: CacheKey) {
        if let Some(n) = self.pins.get_mut(&key) {
            *n -= 1;
            if *n == 0 {
                self.pins.remove(&key);
            }
        }
    }

    pub fn set_limit(&mut self, limit: u64) {
        self.limit = limit;
        self.evict_to_limit();
    }

    /// Removes least recently used, unpinned entries until the cache fits its limit. Returns the
    /// keys removed.
    pub fn evict_to_limit(&mut self) -> Vec<CacheKey> {
        let (mut used, limit) = self.usage();
        let mut order: Vec<(u128, CacheKey)> = self.entries.iter().map(|(k, e)| (e.last_used, *k)).collect();
        order.sort();
        let mut removed = Vec::new();
        for (_, key) in order {
            if used <= limit {
                break;
            }
            if self.pins.contains_key(&key) {
                continue;
            }
            used -= self.remove(key);
            removed.push(key);
        }
        removed
    }

    /// The size of `key`'s entry on disk, if it is there.
    pub fn bytes(&self, key: CacheKey) -> Option<u64> {
        self.entries.get(&key).map(|e| e.bytes)
    }

    /// Removes one entry unless it is pinned (in use). Returns the bytes freed.
    pub fn forget(&mut self, key: CacheKey) -> u64 {
        if self.pins.contains_key(&key) {
            return 0;
        }
        self.remove(key)
    }

    /// Removes every unpinned entry. Returns the bytes freed.
    pub fn clear(&mut self) -> u64 {
        let keys: Vec<CacheKey> = self.entries.keys().copied().filter(|k| !self.pins.contains_key(k)).collect();
        keys.into_iter().map(|k| self.remove(k)).sum()
    }

    fn remove(&mut self, key: CacheKey) -> u64 {
        let Some(e) = self.entries.remove(&key) else { return 0 };
        let _ = fs::remove_dir_all(self.root.join(key.to_string()));
        e.bytes
    }

    fn tick(&mut self) -> u128 {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_nanos());
        self.clock = now.max(self.clock + 1);
        self.clock
    }
}

fn touch(path: &Path) {
    if let Ok(f) = fs::OpenOptions::new().create(true).truncate(false).write(true).open(path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

fn dir_size(dir: &Path) -> io::Result<u64> {
    let mut total = 0;
    for item in fs::read_dir(dir)? {
        let item = item?;
        let meta = item.metadata()?;
        total += if meta.is_dir() { dir_size(&item.path())? } else { meta.len() };
    }
    Ok(total)
}

// -------------------------------------------------------------------------------------- memory

/// Recently used values within a byte budget. A value larger than the whole budget is not kept.
pub struct MemoryLru<V> {
    limit: u64,
    used: u64,
    tick: u64,
    items: HashMap<CacheKey, (V, u64, u64)>,
    order: BTreeMap<u64, CacheKey>,
}

impl<V> MemoryLru<V> {
    pub fn new(limit: u64) -> Self {
        Self { limit, used: 0, tick: 0, items: HashMap::new(), order: BTreeMap::new() }
    }

    pub fn used(&self) -> u64 {
        self.used
    }

    /// The size `key` was stored with, without marking it as used.
    pub fn bytes(&self, key: CacheKey) -> Option<u64> {
        self.items.get(&key).map(|(_, b, _)| *b)
    }

    /// Whether `key` is held, without marking it as used.
    pub fn contains(&self, key: CacheKey) -> bool {
        self.items.contains_key(&key)
    }

    pub fn get(&mut self, key: CacheKey) -> Option<&V> {
        self.tick += 1;
        let tick = self.tick;
        let (_, _, t) = self.items.get_mut(&key)?;
        self.order.remove(t);
        *t = tick;
        self.order.insert(tick, key);
        self.items.get(&key).map(|(v, _, _)| v)
    }

    pub fn insert(&mut self, key: CacheKey, value: V, bytes: u64) {
        self.remove(key);
        if bytes > self.limit {
            return;
        }
        while self.used + bytes > self.limit {
            let Some((_, oldest)) = self.order.pop_first() else { break };
            if let Some((_, b, _)) = self.items.remove(&oldest) {
                self.used -= b;
            }
        }
        self.tick += 1;
        self.order.insert(self.tick, key);
        self.items.insert(key, (value, bytes, self.tick));
        self.used += bytes;
    }

    pub fn remove(&mut self, key: CacheKey) -> Option<V> {
        let (v, b, t) = self.items.remove(&key)?;
        self.order.remove(&t);
        self.used -= b;
        Some(v)
    }

    pub fn set_limit(&mut self, limit: u64) {
        self.limit = limit;
        while self.used > self.limit {
            let Some((_, oldest)) = self.order.pop_first() else { break };
            if let Some((_, b, _)) = self.items.remove(&oldest) {
                self.used -= b;
            }
        }
    }
}

// ---------------------------------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::graph::{NodeFiles, OutputDest, PortRef, ProcessNode};
    use crate::engine::BufferId;
    use crate::model::cdp::envelope_bank::{BankEnvelope, EnvelopeRef};
    use crate::model::cdp::pipeline::PvocSettings;
    use crate::model::cdp::CdpCatalog;
    use std::sync::OnceLock;

    fn catalog() -> &'static CdpCatalog {
        static CAT: OnceLock<CdpCatalog> = OnceLock::new();
        CAT.get_or_init(|| CdpCatalog::load(None).0)
    }

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("shinui-cache-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    fn key(n: u128) -> CacheKey {
        CacheKey(n)
    }

    // ---- keys

    #[test]
    fn keys_print_and_parse_as_32_hex_digits() {
        let k = key(0xabc);
        assert_eq!(k.to_string().len(), 32);
        assert_eq!(CacheKey::parse(&k.to_string()), Some(k));
        assert_eq!(CacheKey::parse("xyz"), None);
    }

    #[test]
    fn field_boundaries_matter() {
        let a = KeyHasher::new().str("ab").str("c").finish();
        let b = KeyHasher::new().str("a").str("bc").finish();
        assert_ne!(a, b);
    }

    #[test]
    fn audio_identity_is_content_based() {
        let ch = vec![vec![0.0, 0.5, -0.5, 0.25], vec![0.1, 0.2, 0.3, 0.4]];
        let same = ch.clone();
        let base = hash_audio(&ch, (1, 3), 48_000, &[]);
        assert_eq!(base, hash_audio(&same, (1, 3), 48_000, &[]), "same samples, same key");
        let mut edited = ch.clone();
        edited[1][2] = 0.31;
        assert_ne!(base, hash_audio(&edited, (1, 3), 48_000, &[]));
        assert_ne!(base, hash_audio(&ch, (0, 3), 48_000, &[]), "range");
        assert_ne!(base, hash_audio(&ch, (1, 3), 44_100, &[]), "rate");
        assert_ne!(base, hash_audio(&ch[..1], (1, 3), 48_000, &[]), "channels");
        assert_ne!(base, hash_audio(&ch, (1, 3), 48_000, &[2]), "a head/tail mark inside the range");
        assert_eq!(base, hash_audio(&ch, (1, 3), 48_000, &[0]), "a mark outside the range doesn't count");
        // Marks are rebased: the same audio and marks at another offset match.
        let shifted = vec![vec![9.0, 0.0, 0.5, -0.5, 0.25], vec![9.0, 0.1, 0.2, 0.3, 0.4]];
        assert_eq!(hash_audio(&ch, (1, 3), 48_000, &[2]), hash_audio(&shifted, (2, 4), 48_000, &[3]));
    }

    struct Fixture {
        g: Graph,
        input: NodeId,
        analyse: NodeId,
        blur: NodeId,
        resynth: NodeId,
    }

    fn fixture() -> Fixture {
        let c = catalog();
        let mut g = Graph::new();
        let input = g.add(NodeKind::Input(InputSource::BufferSelection(BufferId(1))));
        let analyse = g.add(NodeKind::Analyse { pvoc: PvocSettings::default() });
        let blur = g.add(NodeKind::Process(ProcessNode {
            key: "blur_avrg".into(),
            values: vec![ParamValue::Number(50.0)],
            seed: None,
            inlets: None,
            files: NodeFiles::default(),
        }));
        let resynth = g.add(NodeKind::Resynthesise);
        let out = g.add(NodeKind::Output(OutputDest::NewBuffer));
        let p = |node, port| PortRef { node, port };
        for (a, b) in [(input, analyse), (analyse, blur), (blur, resynth), (resynth, out)] {
            g.connect(p(a, 0), p(b, 0), c).unwrap();
        }
        Fixture { g, input, analyse, blur, resynth }
    }

    fn keys_for(g: &Graph, audio: u128, cdp: &str) -> HashMap<NodeId, CacheKey> {
        let c = catalog();
        let v = g.validate(c);
        let program = |b: Backend| if b == Backend::Cdp { cdp.to_string() } else { String::new() };
        let input = |_: &InputSource| Some(CacheKey(audio));
        let file = |_: &Path| None;
        let ctx = KeyContext { catalog_fingerprint: 7, program_identity: &program, input_identity: &input, file_identity: &file };
        compute_keys(g, &v, c, &ctx)
    }

    #[test]
    fn a_parameter_change_rekeys_that_node_and_everything_after_it() {
        let mut f = fixture();
        let before = keys_for(&f.g, 1, "cdp-a");
        let NodeKind::Process(p) = &mut f.g.node_mut(f.blur).unwrap().kind else { unreachable!() };
        p.values[0] = ParamValue::Number(51.0);
        let after = keys_for(&f.g, 1, "cdp-a");
        assert_eq!(before[&f.input], after[&f.input]);
        assert_eq!(before[&f.analyse], after[&f.analyse], "upstream of the edit: unchanged");
        assert_ne!(before[&f.blur], after[&f.blur]);
        assert_ne!(before[&f.resynth], after[&f.resynth], "downstream: rekeyed");
        assert_eq!(after.len(), 4, "the Output has no key");
    }

    #[test]
    fn input_audio_and_program_identity_reach_every_key() {
        let f = fixture();
        let base = keys_for(&f.g, 1, "cdp-a");
        let other_audio = keys_for(&f.g, 2, "cdp-a");
        let other_cdp = keys_for(&f.g, 1, "cdp-b");
        for id in [f.analyse, f.blur, f.resynth] {
            assert_ne!(base[&id], other_audio[&id]);
            assert_ne!(base[&id], other_cdp[&id]);
        }
        assert_eq!(base, keys_for(&f.g, 1, "cdp-a"), "deterministic");
    }

    #[test]
    fn a_bypassed_node_shares_its_inputs_key() {
        let mut f = fixture();
        f.g.node_mut(f.blur).unwrap().bypass = true;
        let k = keys_for(&f.g, 1, "cdp-a");
        assert_eq!(k[&f.blur], k[&f.analyse]);
    }

    #[test]
    fn envelopes_key_by_shape_not_by_name() {
        let mut f = fixture();
        f.g.envelopes.envelopes.push(BankEnvelope { name: "rise".into(), points: vec![(0.0, 0.0), (1.0, 1.0)] });
        let NodeKind::Process(p) = &mut f.g.node_mut(f.blur).unwrap().kind else { unreachable!() };
        p.values[0] = ParamValue::EnvelopeRef(EnvelopeRef { name: "rise".into(), min: 1.0, max: 100.0, invert: false });
        let a = keys_for(&f.g, 1, "cdp-a")[&f.blur];
        // Renamed, same shape: same key.
        f.g.envelopes.envelopes[0].name = "up".into();
        let NodeKind::Process(p) = &mut f.g.node_mut(f.blur).unwrap().kind else { unreachable!() };
        let ParamValue::EnvelopeRef(r) = &mut p.values[0] else { unreachable!() };
        r.name = "up".into();
        assert_eq!(a, keys_for(&f.g, 1, "cdp-a")[&f.blur]);
        // Reshaped: new key.
        f.g.envelopes.envelopes[0].points[1] = (1.0, 0.5);
        assert_ne!(a, keys_for(&f.g, 1, "cdp-a")[&f.blur]);
    }

    #[test]
    fn the_seed_is_part_of_the_key() {
        let mut f = fixture();
        let a = keys_for(&f.g, 1, "cdp-a")[&f.blur];
        let NodeKind::Process(p) = &mut f.g.node_mut(f.blur).unwrap().kind else { unreachable!() };
        p.seed = Some(4127);
        let b = keys_for(&f.g, 1, "cdp-a")[&f.blur];
        let NodeKind::Process(p) = &mut f.g.node_mut(f.blur).unwrap().kind else { unreachable!() };
        p.seed = Some(4128);
        let c = keys_for(&f.g, 1, "cdp-a")[&f.blur];
        assert!(a != b && b != c && a != c);
    }

    #[test]
    fn an_unreadable_input_leaves_its_branch_unkeyed() {
        let f = fixture();
        let c = catalog();
        let v = f.g.validate(c);
        let program = |_: Backend| String::new();
        let input = |_: &InputSource| None;
        let file = |_: &Path| None;
        let ctx = KeyContext { catalog_fingerprint: 0, program_identity: &program, input_identity: &input, file_identity: &file };
        assert!(compute_keys(&f.g, &v, c, &ctx).is_empty());
    }

    // ---- disk

    fn put(cache: &mut DiskCache, k: CacheKey, bytes: usize) {
        let s = cache.stage(k).unwrap();
        fs::write(s.join("value.bin"), vec![0u8; bytes]).unwrap();
        cache.commit(k, &s).unwrap();
    }

    #[test]
    fn commit_then_lookup_and_reopen() {
        let root = scratch("reopen");
        let mut cache = DiskCache::open(&root, 1 << 20).unwrap();
        assert!(cache.lookup(key(1)).is_none());
        put(&mut cache, key(1), 1000);
        let dir = cache.lookup(key(1)).unwrap();
        assert_eq!(fs::read(dir.join("value.bin")).unwrap().len(), 1000);
        drop(cache);
        let mut again = DiskCache::open(&root, 1 << 20).unwrap();
        assert!(again.lookup(key(1)).is_some(), "the cache survives a restart");
        assert!(again.usage().0 >= 1000);
        assert!(!root.join(STAGING_DIR).exists() || fs::read_dir(root.join(STAGING_DIR)).unwrap().next().is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_second_commit_of_the_same_key_keeps_the_first() {
        let root = scratch("dup");
        let mut cache = DiskCache::open(&root, 1 << 20).unwrap();
        put(&mut cache, key(5), 10);
        let s = cache.stage(key(5)).unwrap();
        fs::write(s.join("value.bin"), vec![1u8; 99]).unwrap();
        let dir = cache.commit(key(5), &s).unwrap();
        assert_eq!(fs::read(dir.join("value.bin")).unwrap().len(), 10);
        assert!(!s.exists(), "the losing staging folder is removed");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn eviction_removes_least_recently_used_and_skips_pinned() {
        let root = scratch("evict");
        let mut cache = DiskCache::open(&root, u64::MAX).unwrap();
        for k in 1..=4 {
            put(&mut cache, key(k), 1000);
        }
        cache.lookup(key(1)); // 1 is now the most recent; 2 the oldest
        cache.pin(key(2)); // but 2 is being read
        let per_entry = cache.usage().0 / 4;
        cache.set_limit(per_entry * 2);
        assert!(cache.contains(key(1)) && cache.contains(key(2)));
        assert!(!cache.contains(key(3)) && !cache.contains(key(4)));
        assert!(!root.join(key(3).to_string()).exists());
        cache.unpin(key(2));
        assert_eq!(cache.clear(), per_entry * 2);
        assert_eq!(cache.usage().0, 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn opening_removes_leftover_staging_folders() {
        let root = scratch("leftover");
        let mut cache = DiskCache::open(&root, 1 << 20).unwrap();
        let s = cache.stage(key(9)).unwrap();
        fs::write(s.join("half.bin"), b"partial").unwrap();
        drop(cache); // crash before commit
        let cache = DiskCache::open(&root, 1 << 20).unwrap();
        assert!(!s.exists());
        assert!(!cache.contains(key(9)));
        let _ = fs::remove_dir_all(&root);
    }

    /// Measures how fast an input selection is hashed. Run with
    /// `cargo test -p shinui-core --release --lib hash_audio_throughput -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn hash_audio_throughput() {
        let frames = 48_000 * 60 * 5; // 5 minutes
        let ch: Vec<Vec<f32>> = (0..8).map(|c| (0..frames).map(|i| ((i * (c + 1)) as f32).sin()).collect()).collect();
        let bytes = (frames * 8 * 4) as f64;
        let t = std::time::Instant::now();
        let k = hash_audio(&ch, (0, frames), 48_000, &[]);
        let secs = t.elapsed().as_secs_f64();
        println!("{k}: {:.0} MB in {:.3} s = {:.2} GB/s", bytes / 1e6, secs, bytes / secs / 1e9);
    }

    // ---- memory

    #[test]
    fn memory_lru_keeps_within_budget_and_evicts_oldest() {
        let mut m: MemoryLru<&str> = MemoryLru::new(100);
        m.insert(key(1), "a", 40);
        m.insert(key(2), "b", 40);
        assert_eq!(m.get(key(1)), Some(&"a")); // 1 is now newer than 2
        m.insert(key(3), "c", 40);
        assert_eq!(m.get(key(2)), None, "the least recently used went");
        assert_eq!(m.get(key(1)), Some(&"a"));
        assert_eq!(m.used(), 80);
        m.insert(key(4), "huge", 101);
        assert_eq!(m.get(key(4)), None, "larger than the whole budget: not kept");
        m.set_limit(40);
        assert_eq!(m.used(), 40);
    }
}
