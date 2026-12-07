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
    /// Frames at the end that are an effect's tail (Airwindows), not processed input. Delivery
    /// rings them over the audio after the selection instead of inserting them.
    pub tail_frames: usize,
}

impl AudioValue {
    pub fn new(channels: Vec<Vec<f32>>, sample_rate: u32) -> Self {
        Self { channels: Arc::new(channels), sample_rate, head_tail_marks: Vec::new(), tail_frames: 0 }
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

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Audio(AudioValue),
    Spectral(SpectralValue),
    /// Several audio results (a CDP glob output), in order.
    AudioSet(Vec<AudioValue>),
}

impl Value {
    /// Bytes held, for the memory cache's budget.
    pub fn bytes(&self) -> u64 {
        match self {
            Value::Audio(a) => a.bytes(),
            Value::Spectral(s) => s.bytes(),
            Value::AudioSet(items) => items.iter().map(AudioValue::bytes).sum(),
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
    /// A CDP sidecar file (e.g. a `matrix` result), to offer for saving.
    pub sidecar: Option<Vec<u8>>,
    pub notices: Vec<Notice>,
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
        tail_frames,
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
    }
    for n in &out.side.notices {
        match n {
            Notice::ClipHeadroom { db } => meta.push(format!("notice_clip_db={db}")),
            Notice::LanePadded { frames } => meta.push(format!("notice_pad_frames={frames}")),
        }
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
    side.sidecar = fs::read(dir.join("sidecar.bin")).ok();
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
            tail_frames: 1,
        };
        let cases = vec![
            NodeOutput {
                value: Value::Audio(audio.clone()),
                side: SideOutputs {
                    picture_png: Some(vec![137, 80, 78, 71]),
                    sidecar: Some(b"matrix".to_vec()),
                    notices: vec![Notice::ClipHeadroom { db: -3.5 }, Notice::LanePadded { frames: 12 }],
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
        ];
        for (i, out) in cases.into_iter().enumerate() {
            let dir = scratch(&format!("rt{i}"));
            save(&out, &dir).unwrap();
            assert_eq!(load(&dir).unwrap(), out, "case {i}");
            let _ = fs::remove_dir_all(&dir);
        }
    }
}
