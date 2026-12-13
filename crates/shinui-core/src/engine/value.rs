//! What flows on cables, what a node run produces, and how both are stored in the disk cache.
//!
//! On disk (one cache folder per node result):
//! - `meta.txt`: `key=value` lines (kind, sample rate, length, tail, marks, FFT settings,
//!   notices);
//! - audio as 32-bit float WAV (`audio.wav`, or `item_N.wav` for a set) — lossless between
//!   nodes, as decided;
//! - spectral data as the `.ana` files themselves (`c1.ana`, …);
//! - side outputs: `picture.png` (a Praat drawing), `sidecar.bin` (CDP matrix files).

use std::fs;
use std::io;
use std::path::Path;
use std::sync::Arc;

use crate::engine::spectral::SpectralValue;
use crate::model::cdp::pipeline::PvocSettings;
use crate::model::document::Document;

/// Audio on a cable. The samples are shared (`Arc`), so passing a value on is free.
#[derive(Debug, Clone, PartialEq)]
pub struct AudioValue {
    pub channels: Arc<Vec<Vec<f32>>>,
    pub sample_rate: u32,
    /// Head/tail marks inside this audio (CDP DISTMORE), relative to its start.
    pub head_tail_marks: Vec<usize>,
    /// shinui's markers inside this audio, relative to its start (Peephole Montage's
    /// peepholes, `praat_marker_input`).
    pub markers: Vec<usize>,
    /// Frames at the end that are an effect's tail (Airwindows), not processed input. Delivery
    /// rings them over the audio after the selection instead of inserting them.
    pub tail_frames: usize,
    /// The source file's name without its extension, carried only into a process that renames
    /// its inputs in Praat (`praat_name_inputs`, Rhythmic Imprinting).
    pub name: Option<String>,
}

impl AudioValue {
    pub fn new(channels: Vec<Vec<f32>>, sample_rate: u32) -> Self {
        Self { channels: Arc::new(channels), sample_rate, head_tail_marks: Vec::new(), markers: Vec::new(), tail_frames: 0, name: None }
    }

    pub fn frames(&self) -> usize {
        self.channels.iter().map(Vec::len).max().unwrap_or(0)
    }

    pub fn duration_secs(&self) -> f64 {
        if self.sample_rate == 0 { 0.0 } else { self.frames() as f64 / f64::from(self.sample_rate) }
    }

    pub fn has_audio(&self) -> bool {
        self.channels.iter().any(|c| !c.is_empty())
    }

    fn bytes(&self) -> u64 {
        self.channels.iter().map(|c| c.len() as u64 * 4).sum()
    }
}

/// A pitch curve on a cable (M1′ L): `(seconds, Hz)` points, 0 Hz where CDP found no pitch.
#[derive(Debug, Clone, PartialEq)]
pub struct CurveValue {
    pub points: Arc<Vec<(f64, f64)>>,
    /// The CDP binary pitch file it descends from; a transform needs it (`PitchCurve`).
    pub template: Option<Arc<Vec<u8>>>,
    /// The length of the audio it describes, in seconds: a curve going into a parameter is
    /// stretched from this to the input's length (decided 2026-12-10).
    pub len_secs: f64,
}

/// CDP formant data on a cable: a whole envelope (`formants get`) or one frozen instant
/// (`oneform get`), as CDP wrote it.
#[derive(Debug, Clone, PartialEq)]
pub struct FormantValue {
    pub kind: crate::model::formant::FormantBufferKind,
    pub bytes: Arc<Vec<u8>>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Audio(AudioValue),
    Spectral(SpectralValue),
    /// Several audio results (a CDP glob output), in order.
    AudioSet(Vec<AudioValue>),
    Curve(CurveValue),
    Formants(FormantValue),
    /// An optional inlet with no cable (a pitch-curve parameter's): the node uses its own value.
    Empty,
}

impl Value {
    /// Bytes held, for the memory cache's budget.
    pub fn bytes(&self) -> u64 {
        match self {
            Value::Audio(a) => a.bytes(),
            Value::Spectral(s) => s.bytes(),
            Value::AudioSet(items) => items.iter().map(AudioValue::bytes).sum(),
            Value::Curve(c) => c.points.len() as u64 * 16 + c.template.as_ref().map_or(0, |t| t.len() as u64),
            Value::Formants(f) => f.bytes.len() as u64,
            Value::Empty => 0,
        }
    }

    pub fn curve(&self) -> Option<&CurveValue> {
        match self {
            Value::Curve(c) => Some(c),
            _ => None,
        }
    }

    pub fn formants(&self) -> Option<&FormantValue> {
        match self {
            Value::Formants(f) => Some(f),
            _ => None,
        }
    }

    pub fn audio(&self) -> Option<&AudioValue> {
        match self {
            Value::Audio(a) => Some(a),
            _ => None,
        }
    }

    pub fn spectral(&self) -> Option<&SpectralValue> {
        match self {
            Value::Spectral(s) => Some(s),
            _ => None,
        }
    }
}

/// Something about a result worth telling the user, which isn't an error.
#[derive(Debug, Clone, PartialEq)]
pub enum Notice {
    /// CDP's output was scaled down by this many dB to stay below full scale.
    ClipHeadroom { db: f32 },
    /// Channels came back different lengths and the shorter ones were padded with silence.
    LanePadded { frames: usize },
}

/// Results that are not on a cable: shown by the UI next to the node or the result.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SideOutputs {
    /// A Praat drawing, PNG-encoded.
    pub picture_png: Option<Vec<u8>>,
    /// A paginated Praat picture's pages, PNG-encoded, in order (Pitch Contour Graphic Score).
    pub pages: Vec<Vec<u8>>,
    /// Marks an analysis found, (seconds into its input, name): CHORD DETECTION's chords.
    pub marks: Vec<(f64, String)>,
    /// An analysis's text report (Praat's Info window).
    pub report: Option<String>,
    /// A CDP sidecar file (e.g. a `matrix` result), to offer for saving.
    pub sidecar: Option<Vec<u8>>,
    /// Names for the items of an AudioSet result, `{name}` standing for the result's name
    /// (Gestural Interplay's mix and voices). Kept in the disk cache too.
    pub item_names: Vec<String>,
    pub notices: Vec<Notice>,
    /// Where `sidecar` is written when an Apply delivers this result (`praat_kept_file`).
    pub keep_path: Option<std::path::PathBuf>,
}

/// Everything one node run produced.
#[derive(Debug, Clone, PartialEq)]
pub struct NodeOutput {
    pub value: Value,
    pub side: SideOutputs,
}

impl NodeOutput {
    pub fn bytes(&self) -> u64 {
        self.value.bytes()
            + self.side.picture_png.as_ref().map_or(0, |p| p.len() as u64)
            + self.side.pages.iter().map(|p| p.len() as u64).sum::<u64>()
            + self.side.sidecar.as_ref().map_or(0, |s| s.len() as u64)
    }
}

// ---------------------------------------------------------------------------- disk format

fn bad(msg: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, msg.into())
}

fn write_wav(dir: &Path, name: &str, audio: &AudioValue) -> io::Result<()> {
    let doc = Document {
        channels: audio.channels.as_ref().clone().into(),
        sample_rate: audio.sample_rate,
        bits_per_sample: 32,
        ..Document::default()
    };
    crate::model::io::save_wav(&doc, dir.join(name)).map_err(|e| io::Error::other(e.to_string()))
}

fn read_wav(dir: &Path, name: &str, tail_frames: usize, marks: Vec<usize>) -> io::Result<AudioValue> {
    let doc = crate::model::io::load_wav(dir.join(name)).map_err(|e| bad(e.to_string()))?;
    Ok(AudioValue {
        channels: Arc::new(doc.channels.to_vec()),
        sample_rate: doc.sample_rate,
        head_tail_marks: marks,
        markers: Vec::new(),
        tail_frames,
        name: None,
    })
}

fn join<T: ToString>(v: &[T]) -> String {
    v.iter().map(ToString::to_string).collect::<Vec<_>>().join(",")
}

fn split_usize(s: &str) -> io::Result<Vec<usize>> {
    if s.is_empty() {
        return Ok(Vec::new());
    }
    s.split(',').map(|x| x.parse().map_err(|_| bad(format!("bad number {x}")))).collect()
}

/// Writes `out` into an empty folder (a cache staging folder).
pub fn save(out: &NodeOutput, dir: &Path) -> io::Result<()> {
    let mut meta: Vec<String> = Vec::new();
    match &out.value {
        Value::Audio(a) => {
            meta.push("kind=audio".into());
            meta.push(format!("tail={}", a.tail_frames));
            meta.push(format!("marks={}", join(&a.head_tail_marks)));
            write_wav(dir, "audio.wav", a)?;
        }
        Value::AudioSet(items) => {
            meta.push("kind=set".into());
            meta.push(format!("items={}", items.len()));
            for (i, a) in items.iter().enumerate() {
                write_wav(dir, &format!("item_{i}.wav"), a)?;
            }
        }
        Value::Spectral(s) => {
            meta.push("kind=spectral".into());
            meta.push(format!("lanes={}", s.lanes.len()));
            meta.push(format!("rate={}", s.sample_rate));
            meta.push(format!("len={}", s.len_samples));
            meta.push(format!("points={}", s.pvoc.points));
            meta.push(format!("overlap={}", s.pvoc.overlap));
            for (i, lane) in s.lanes.iter().enumerate() {
                fs::write(dir.join(format!("c{}.ana", i + 1)), lane)?;
            }
        }
        Value::Curve(c) => {
            meta.push("kind=curve".into());
            // `{:?}` writes the shortest text that reads back to the same f64.
            meta.push(format!("len_secs={:?}", c.len_secs));
            let text: String = c.points.iter().map(|(t, hz)| format!("{t:?} {hz:?}\n")).collect();
            fs::write(dir.join("curve.txt"), text)?;
            if let Some(t) = &c.template {
                fs::write(dir.join("curve.pch"), t.as_slice())?;
            }
        }
        Value::Formants(f) => {
            meta.push(format!("kind={}", match f.kind {
                crate::model::formant::FormantBufferKind::Formant => "formants",
                crate::model::formant::FormantBufferKind::Snapshot => "snapshot",
            }));
            fs::write(dir.join("formants.for"), f.bytes.as_slice())?;
        }
        Value::Empty => return Err(bad("an empty inlet is never a result")),
    }
    for n in &out.side.notices {
        match n {
            Notice::ClipHeadroom { db } => meta.push(format!("notice_clip_db={db}")),
            Notice::LanePadded { frames } => meta.push(format!("notice_pad_frames={frames}")),
        }
    }
    if !out.side.marks.is_empty() {
        // One per line: `{:?}` seconds, a tab, the name (tabs and newlines in it escaped).
        let text: String = out.side.marks.iter().map(|(t, n)| format!("{t:?}\t{}\n", n.replace('\\', "\\\\").replace('\t', "\\t").replace('\n', "\\n"))).collect();
        fs::write(dir.join("marks.txt"), text)?;
    }
    if let Some(p) = &out.side.keep_path {
        fs::write(dir.join("keep_path.txt"), p.to_string_lossy().as_bytes())?;
    }
    if !out.side.item_names.is_empty() {
        fs::write(dir.join("item_names.txt"), out.side.item_names.join("\n"))?;
    }
    if let Some(r) = &out.side.report {
        fs::write(dir.join("report.txt"), r)?;
    }
    for (i, page) in out.side.pages.iter().enumerate() {
        fs::write(dir.join(format!("page_{i:04}.png")), page)?;
    }
    if let Some(png) = &out.side.picture_png {
        fs::write(dir.join("picture.png"), png)?;
    }
    if let Some(bytes) = &out.side.sidecar {
        fs::write(dir.join("sidecar.bin"), bytes)?;
    }
    meta.push(String::new());
    fs::write(dir.join("meta.txt"), meta.join("\n"))
}

/// Reads a result written by [`save`].
pub fn load(dir: &Path) -> io::Result<NodeOutput> {
    let text = fs::read_to_string(dir.join("meta.txt"))?;
    let mut fields: Vec<(String, String)> = Vec::new();
    for line in text.lines().filter(|l| !l.is_empty()) {
        let (k, v) = line.split_once('=').ok_or_else(|| bad(format!("bad meta line {line}")))?;
        fields.push((k.to_string(), v.to_string()));
    }
    let get = |k: &str| fields.iter().find(|(key, _)| key == k).map(|(_, v)| v.as_str());
    let num = |k: &str| -> io::Result<u64> {
        get(k).ok_or_else(|| bad(format!("missing {k}")))?.parse().map_err(|_| bad(format!("bad {k}")))
    };
    let value = match get("kind") {
        Some("audio") => Value::Audio(read_wav(dir, "audio.wav", num("tail")? as usize, split_usize(get("marks").unwrap_or(""))?)?),
        Some("set") => {
            let n = num("items")? as usize;
            Value::AudioSet((0..n).map(|i| read_wav(dir, &format!("item_{i}.wav"), 0, Vec::new())).collect::<io::Result<_>>()?)
        }
        Some("spectral") => {
            let lanes = (0..num("lanes")? as usize)
                .map(|i| fs::read(dir.join(format!("c{}.ana", i + 1))))
                .collect::<io::Result<_>>()?;
            Value::Spectral(SpectralValue {
                lanes,
                pvoc: PvocSettings { points: num("points")? as u32, overlap: num("overlap")? as u32 },
                sample_rate: num("rate")? as u32,
                len_samples: num("len")? as usize,
            })
        }
        Some("curve") => {
            let text = fs::read_to_string(dir.join("curve.txt"))?;
            let points = text
                .lines()
                .filter(|l| !l.is_empty())
                .map(|l| {
                    let (t, hz) = l.split_once(' ').ok_or_else(|| bad("bad curve line"))?;
                    Ok((t.parse().map_err(|_| bad("bad time"))?, hz.parse().map_err(|_| bad("bad Hz"))?))
                })
                .collect::<io::Result<Vec<(f64, f64)>>>()?;
            let len_secs = get("len_secs").ok_or_else(|| bad("missing len_secs"))?.parse().map_err(|_| bad("bad len_secs"))?;
            Value::Curve(CurveValue { points: Arc::new(points), template: fs::read(dir.join("curve.pch")).ok().map(Arc::new), len_secs })
        }
        Some(k @ ("formants" | "snapshot")) => Value::Formants(FormantValue {
            kind: if k == "formants" { crate::model::formant::FormantBufferKind::Formant } else { crate::model::formant::FormantBufferKind::Snapshot },
            bytes: Arc::new(fs::read(dir.join("formants.for"))?),
        }),
        other => return Err(bad(format!("unknown kind {other:?}"))),
    };
    let mut side = SideOutputs::default();
    for (k, v) in &fields {
        match k.as_str() {
            "notice_clip_db" => side.notices.push(Notice::ClipHeadroom { db: v.parse().map_err(|_| bad("bad clip db"))? }),
            "notice_pad_frames" => side.notices.push(Notice::LanePadded { frames: v.parse().map_err(|_| bad("bad pad"))? }),
            _ => {}
        }
    }
    side.picture_png = fs::read(dir.join("picture.png")).ok();
    side.report = fs::read_to_string(dir.join("report.txt")).ok();
    side.item_names = fs::read_to_string(dir.join("item_names.txt")).map(|t| t.lines().map(String::from).collect()).unwrap_or_default();
    if let Ok(text) = fs::read_to_string(dir.join("marks.txt")) {
        for line in text.lines() {
            let (t, n) = line.split_once('\t').ok_or_else(|| bad("bad mark line"))?;
            let mut name = String::new();
            let mut chars = n.chars();
            while let Some(c) = chars.next() {
                if c == '\\' {
                    match chars.next() {
                        Some('t') => name.push('\t'),
                        Some('n') => name.push('\n'),
                        Some(o) => name.push(o),
                        None => {}
                    }
                } else {
                    name.push(c);
                }
            }
            side.marks.push((t.parse().map_err(|_| bad("bad mark time"))?, name));
        }
    }
    let mut pages: Vec<std::path::PathBuf> = fs::read_dir(dir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("page_") && n.ends_with(".png")))
        .collect();
    pages.sort();
    side.pages = pages.iter().map(fs::read).collect::<io::Result<_>>()?;
    side.sidecar = fs::read(dir.join("sidecar.bin")).ok();
    side.keep_path = fs::read_to_string(dir.join("keep_path.txt")).ok().map(std::path::PathBuf::from);
    Ok(NodeOutput { value, side })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("shinui-value-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn every_kind_of_result_round_trips_losslessly() {
        let audio = AudioValue {
            channels: Arc::new(vec![vec![0.1, -0.25, 0.3333333], vec![1.5, -2.0, 0.0]]),
            sample_rate: 96_000,
            head_tail_marks: vec![1, 2],
            markers: Vec::new(),
            tail_frames: 1,
            name: None,
        };
        let cases = vec![
            NodeOutput {
                value: Value::Audio(audio.clone()),
                side: SideOutputs {
                    picture_png: Some(vec![137, 80, 78, 71]),
                    pages: vec![vec![1, 2], vec![3]],
                    marks: vec![(0.25, "C maj".into()), (1.5, "A\tmin\\7".into())],
                    report: Some("frames: 3\n".into()),
                    sidecar: Some(b"matrix".to_vec()),
                    notices: vec![Notice::ClipHeadroom { db: -3.5 }, Notice::LanePadded { frames: 12 }],
                    item_names: vec!["{name}".into(), "{name} – voice A".into()],
                    keep_path: Some("/x/draw_contours/draw_contour_1.txt".into()),
                },
            },
            NodeOutput {
                value: Value::AudioSet(vec![AudioValue::new(vec![vec![0.5; 4]], 44_100), AudioValue::new(vec![vec![-0.5; 2]], 44_100)]),
                side: SideOutputs::default(),
            },
            NodeOutput {
                value: Value::Spectral(SpectralValue {
                    lanes: vec![vec![1, 2, 3], vec![4]],
                    pvoc: PvocSettings { points: 2048, overlap: 4 },
                    sample_rate: 48_000,
                    len_samples: 12_345,
                }),
                side: SideOutputs::default(),
            },
            NodeOutput {
                value: Value::Curve(CurveValue {
                    points: Arc::new(vec![(0.0, 0.0), (0.011609977324263039, 220.12345678901), (1.0 / 3.0, 440.0)]),
                    template: Some(Arc::new(vec![82, 73, 70, 70])),
                    len_secs: 1.25,
                }),
                side: SideOutputs::default(),
            },
            NodeOutput {
                value: Value::Formants(FormantValue { kind: crate::model::formant::FormantBufferKind::Snapshot, bytes: Arc::new(vec![1, 2, 3]) }),
                side: SideOutputs::default(),
            },
        ];
        for (i, out) in cases.into_iter().enumerate() {
            let dir = scratch(&format!("rt{i}"));
            save(&out, &dir).unwrap();
            assert_eq!(load(&dir).unwrap(), out, "case {i}");
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
