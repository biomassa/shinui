//! Stochastic Composer, native (praatAudioTools `Time & Granular/Stochastic_Composer.praat` v1.4,
//! decided 2026-12-11): recordings proposed at random from a corpus folder; the composer
//! auditions each, accepts or rejects it, and finishes with one new sound. Nothing is analysed:
//! the only selection is a uniform random draw, as in the script.
//!
//! Rules kept from the script:
//! - the corpus is the folder's own audio files (not its subfolders); unreadable ones are
//!   skipped and listed;
//! - one session format: the highest sample rate found (nothing is downsampled), stereo if any
//!   file has two or more channels (mono is duplicated, more than two channels mixed to mono
//!   first);
//! - a proposal is never the recording just rejected, nor the last accepted one, while any
//!   other choice exists; with only those left the last accepted comes first, then the
//!   rejected one;
//! - Transition gap = exact silence between accepted recordings; Edge fade = raised-cosine fade
//!   in and out on each recording, at most half its length;
//! - "Against the selection": the reference is only listened to; Finish keeps the new voice.

use std::path::{Path, PathBuf};

/// A readable recording of the corpus.
#[derive(Debug, Clone)]
pub struct Clip {
    pub path: PathBuf,
    pub name: String,
    pub frames: usize,
    pub rate: u32,
    pub channels: usize,
}

impl Clip {
    pub fn seconds(&self) -> f64 {
        self.frames as f64 / f64::from(self.rate.max(1))
    }
}

/// The corpus as scanned: readable clips (sorted by name) and the skipped files with why.
#[derive(Debug, Clone, Default)]
pub struct Corpus {
    pub folder: PathBuf,
    pub clips: Vec<Clip>,
    pub skipped: Vec<(String, String)>,
}

/// Reads every audio file of `folder` once (not its subfolders, not hidden files).
pub fn scan(folder: &Path) -> std::io::Result<Corpus> {
    let mut entries: Vec<PathBuf> = std::fs::read_dir(folder)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| !p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with('.')))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| crate::model::io::IMPORT_EXTENSIONS.iter().any(|x| x.eq_ignore_ascii_case(e)))
        })
        .collect();
    entries.sort();
    let mut corpus = Corpus { folder: folder.to_path_buf(), ..Corpus::default() };
    for path in entries {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        match crate::model::io::load_audio(&path) {
            Ok(doc) if doc.len_samples() > 0 && !doc.channels.is_empty() => corpus.clips.push(Clip {
                path,
                name,
                frames: doc.len_samples(),
                rate: doc.sample_rate,
                channels: doc.channels.len(),
            }),
            Ok(_) => corpus.skipped.push((name, "empty".into())),
            Err(e) => corpus.skipped.push((name, e.to_string())),
        }
    }
    Ok(corpus)
}

/// What an audition plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audition {
    /// The candidate alone.
    Candidate,
    /// From the start of the last accepted recording to the end of the candidate.
    Local,
    /// The whole composition, then the candidate.
    Global,
    /// The composition so far, without the candidate.
    Composition,
}

/// A composing session.
pub struct Session {
    pub corpus: Corpus,
    pub rate: u32,
    pub stereo: bool,
    pub accepted: Vec<usize>,
    pub candidate: Option<usize>,
    last_rejected: Option<usize>,
    pub gap_ms: f64,
    pub fade_ms: f64,
    /// The existing voice ("Against the selection"), at the session rate and width.
    reference: Option<Vec<Vec<f32>>>,
    rng: u64,
}

impl Session {
    /// `seed` 0 = a new seed every session. `reference`: (channels, rate) of the selection.
    pub fn new(corpus: Corpus, seed: u64, reference: Option<(Vec<Vec<f32>>, u32)>) -> Self {
        let max_rate = corpus.clips.iter().map(|c| c.rate).max().unwrap_or(44_100);
        let rate = reference.as_ref().map_or(max_rate, |(_, r)| max_rate.max(*r));
        let stereo = corpus.clips.iter().any(|c| c.channels >= 2) || reference.as_ref().is_some_and(|(c, _)| c.len() >= 2);
        let width = if stereo { 2 } else { 1 };
        let reference = reference.map(|(ch, r)| conform(ch, r, rate, width));
        let rng = if seed == 0 {
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(1, |d| d.as_nanos() as u64) | 1
        } else {
            seed
        };
        Self { corpus, rate, stereo, accepted: Vec::new(), candidate: None, last_rejected: None, gap_ms: 0.0, fade_ms: 0.0, reference, rng }
    }

    pub fn against(&self) -> bool {
        self.reference.is_some()
    }

    fn next_random(&mut self, n: usize) -> usize {
        // xorshift64*: uniform enough for a draw over a corpus.
        self.rng ^= self.rng >> 12;
        self.rng ^= self.rng << 25;
        self.rng ^= self.rng >> 27;
        (self.rng.wrapping_mul(0x2545_f491_4f6c_dd1d) % n as u64) as usize
    }

    /// Draws the next candidate (none for an empty corpus).
    pub fn propose(&mut self) {
        let n = self.corpus.clips.len();
        if n == 0 {
            self.candidate = None;
            return;
        }
        let last = self.accepted.last().copied();
        let pool: Vec<usize> = (0..n).filter(|&i| Some(i) != last && Some(i) != self.last_rejected).collect();
        self.candidate = Some(if pool.is_empty() {
            // Only the last accepted and/or the rejected one exist: the last accepted first.
            last.or(self.last_rejected).unwrap_or(0)
        } else {
            pool[self.next_random(pool.len())]
        });
    }

    pub fn accept(&mut self) {
        if let Some(c) = self.candidate.take() {
            self.accepted.push(c);
            self.last_rejected = None;
            self.propose();
        }
    }

    pub fn reject(&mut self) {
        if let Some(c) = self.candidate.take() {
            self.last_rejected = Some(c);
            self.propose();
        }
    }

    /// Removes the last accepted recording; a candidate that would now repeat the new last one
    /// is withdrawn and another drawn.
    pub fn undo(&mut self) {
        if self.accepted.pop().is_some() && self.candidate.is_some() && self.candidate == self.accepted.last().copied() {
            self.propose();
        }
    }

    pub fn total_seconds(&self) -> f64 {
        let gaps = self.accepted.len().saturating_sub(1) as f64 * self.gap_ms / 1000.0;
        self.accepted.iter().map(|&i| self.corpus.clips[i].seconds()).sum::<f64>() + gaps
    }

    fn width(&self) -> usize {
        if self.stereo { 2 } else { 1 }
    }

    /// One recording at the session format, with its edge fades.
    pub fn clip_audio(&self, i: usize) -> std::io::Result<Vec<Vec<f32>>> {
        let clip = &self.corpus.clips[i];
        let doc = crate::model::io::load_audio(&clip.path).map_err(|e| std::io::Error::other(e.to_string()))?;
        let mut ch = conform(doc.channels.to_vec(), doc.sample_rate, self.rate, self.width());
        edge_fade(&mut ch, (self.fade_ms / 1000.0 * f64::from(self.rate)).round() as usize);
        Ok(ch)
    }

    fn gap(&self) -> usize {
        (self.gap_ms.max(0.0) / 1000.0 * f64::from(self.rate)).round() as usize
    }

    /// The accepted recordings joined with the gaps (the new voice only).
    pub fn composition(&self) -> std::io::Result<Vec<Vec<f32>>> {
        let mut out = vec![Vec::new(); self.width()];
        for (k, &i) in self.accepted.iter().enumerate() {
            if k > 0 {
                pad(&mut out, self.gap());
            }
            append(&mut out, &self.clip_audio(i)?);
        }
        Ok(out)
    }

    /// What an audition plays, mixed with the reference over the same span when composing
    /// against it, and scaled down to 0.999 if it would clip (for listening only).
    pub fn audition(&self, kind: Audition) -> std::io::Result<Vec<Vec<f32>>> {
        let width = self.width();
        let candidate = self.candidate.map(|c| self.clip_audio(c)).transpose()?;
        let composition = self.composition()?;
        let comp_len = composition[0].len();
        // (audio, its start on the composition's timeline)
        let (mut voice, start) = match kind {
            Audition::Candidate => (candidate.clone().unwrap_or_else(|| vec![Vec::new(); width]), None),
            Audition::Composition => (composition, Some(0)),
            Audition::Global => {
                let mut v = composition;
                if let Some(c) = &candidate {
                    if comp_len > 0 {
                        pad(&mut v, self.gap());
                    }
                    append(&mut v, c);
                }
                (v, Some(0))
            }
            Audition::Local => {
                let last_len = match self.accepted.last() {
                    Some(&i) => self.clip_audio(i)?[0].len(),
                    None => 0,
                };
                let from = comp_len - last_len;
                let mut v: Vec<Vec<f32>> = composition.iter().map(|c| c[from..].to_vec()).collect();
                if let Some(c) = &candidate {
                    if comp_len > 0 {
                        pad(&mut v, self.gap());
                    }
                    append(&mut v, c);
                }
                (v, Some(from))
            }
        };
        if let (Some(reference), Some(start)) = (&self.reference, start) {
            let len = voice[0].len().max(match kind {
                Audition::Global | Audition::Composition => reference[0].len().saturating_sub(start),
                _ => 0,
            });
            for (v, r) in voice.iter_mut().zip(reference) {
                v.resize(len, 0.0);
                for (k, x) in v.iter_mut().enumerate() {
                    *x += r.get(start + k).copied().unwrap_or(0.0);
                }
            }
        }
        let peak = voice.iter().flatten().fold(0.0f32, |m, &x| m.max(x.abs()));
        if peak > 0.999 {
            let g = 0.999 / peak;
            voice.iter_mut().flatten().for_each(|x| *x *= g);
        }
        Ok(voice)
    }
}

/// To `rate` and `width` channels: more than two channels mixed to mono first, mono duplicated.
fn conform(mut ch: Vec<Vec<f32>>, from: u32, rate: u32, width: usize) -> Vec<Vec<f32>> {
    if ch.len() > 2 {
        let n = ch.len() as f32;
        let len = ch.iter().map(Vec::len).min().unwrap_or(0);
        ch = vec![(0..len).map(|k| ch.iter().map(|c| c[k]).sum::<f32>() / n).collect()];
    }
    if from != rate && from > 0 {
        ch = crate::commands::resample::resample_channels(&ch, f64::from(rate) / f64::from(from));
    }
    match (ch.len(), width) {
        (1, 2) => vec![ch[0].clone(), ch[0].clone()],
        (2, 1) => vec![ch[0].iter().zip(&ch[1]).map(|(a, b)| (a + b) / 2.0).collect()],
        _ => ch,
    }
}

/// Raised-cosine fade in and out over `n` frames, at most half the length.
fn edge_fade(ch: &mut [Vec<f32>], n: usize) {
    for c in ch {
        let n = n.min(c.len() / 2);
        for k in 0..n {
            let g = 0.5 - 0.5 * (std::f32::consts::PI * k as f32 / n as f32).cos();
            let len = c.len();
            c[k] *= g;
            c[len - 1 - k] *= g;
        }
    }
}

fn pad(out: &mut [Vec<f32>], n: usize) {
    for c in out {
        c.resize(c.len() + n, 0.0);
    }
}

fn append(out: &mut [Vec<f32>], add: &[Vec<f32>]) {
    for (o, a) in out.iter_mut().zip(add) {
        o.extend_from_slice(a);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn corpus(n: usize) -> Corpus {
        Corpus {
            folder: PathBuf::new(),
            clips: (0..n)
                .map(|i| Clip { path: PathBuf::new(), name: format!("c{i}"), frames: 100, rate: 44_100, channels: 1 })
                .collect(),
            skipped: Vec::new(),
        }
    }

    /// Never the one just rejected nor the last accepted while others exist.
    #[test]
    fn proposals_avoid_the_rejected_and_the_last_accepted() {
        let mut s = Session::new(corpus(5), 7, None);
        s.propose();
        for _ in 0..200 {
            let c = s.candidate.unwrap();
            if c % 2 == 0 {
                s.accept();
                assert_ne!(s.candidate, Some(c), "not the one just accepted");
            } else {
                s.reject();
                assert_ne!(s.candidate, Some(c), "not the one just rejected");
            }
        }
    }

    /// Two recordings: rejecting never stalls; one recording is proposed again.
    #[test]
    fn small_corpora_always_propose() {
        let mut s = Session::new(corpus(1), 3, None);
        s.propose();
        s.accept();
        assert_eq!(s.candidate, Some(0));
        s.reject();
        assert_eq!(s.candidate, Some(0));
        let mut s = Session::new(corpus(2), 3, None);
        s.propose();
        let first = s.candidate.unwrap();
        s.accept();
        assert_eq!(s.candidate, Some(1 - first));
        s.reject();
        assert_eq!(s.candidate, Some(first), "the last accepted comes first");
    }

    /// Undo withdraws a candidate that would repeat the new last recording.
    #[test]
    fn undo_withdraws_a_repeating_candidate() {
        let mut s = Session::new(corpus(3), 11, None);
        s.accepted = vec![0, 1];
        s.candidate = Some(0);
        s.undo();
        assert_eq!(s.accepted, vec![0]);
        assert_ne!(s.candidate, Some(0));
    }

    #[test]
    fn conform_widens_mixes_and_resamples() {
        let mono = vec![vec![1.0f32; 100]];
        assert_eq!(conform(mono.clone(), 44_100, 44_100, 2).len(), 2);
        let quad = vec![vec![1.0f32; 10], vec![0.0; 10], vec![1.0; 10], vec![0.0; 10]];
        let m = conform(quad, 44_100, 44_100, 1);
        assert_eq!(m.len(), 1);
        assert!((m[0][0] - 0.5).abs() < 1e-6);
        let up = conform(vec![vec![0.0f32; 22_050]], 22_050, 44_100, 1);
        assert!((up[0].len() as i64 - 44_100).abs() < 4, "{}", up[0].len());
    }

    /// A real folder: mixed rates and widths, an unreadable file skipped; the composition has
    /// the session format, the gaps, and Local / Global / against-the-selection auditions.
    #[test]
    fn a_session_over_a_real_folder() {
        use crate::model::document::Document;
        let dir = std::env::temp_dir().join(format!("shinui-sc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let write = |name: &str, ch: Vec<Vec<f32>>, rate: u32| {
            let doc = Document { channels: ch.into(), sample_rate: rate, ..Default::default() };
            crate::model::io::save_wav(&doc, dir.join(name)).unwrap();
        };
        write("a.wav", vec![vec![0.1; 4410]], 44_100); // 0.1 s mono
        write("b.wav", vec![vec![0.2; 9600], vec![0.2; 9600]], 48_000); // 0.2 s stereo
        write("c.wav", vec![vec![0.3; 22_050]], 22_050); // 1 s mono at 22.05k
        std::fs::write(dir.join("broken.wav"), b"not audio").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        let corpus = scan(&dir).unwrap();
        assert_eq!(corpus.clips.len(), 3);
        assert_eq!(corpus.skipped.len(), 1, "{:?}", corpus.skipped);
        let mut s = Session::new(corpus, 5, None);
        assert_eq!(s.rate, 48_000, "the highest rate");
        assert!(s.stereo, "stereo when any file is");
        s.gap_ms = 100.0;
        s.propose();
        s.accept();
        s.accept();
        let comp = s.composition().unwrap();
        assert_eq!(comp.len(), 2);
        let secs = comp[0].len() as f64 / 48_000.0;
        assert!((secs - s.total_seconds()).abs() < 0.01, "{secs} vs {}", s.total_seconds());
        let global = s.audition(Audition::Global).unwrap();
        let cand = s.audition(Audition::Candidate).unwrap();
        assert!((global[0].len() as i64 - (comp[0].len() + 4800 + cand[0].len()) as i64).abs() < 4);
        let local = s.audition(Audition::Local).unwrap();
        assert!(local[0].len() < global[0].len());
        // Against a 2 s reference: Composition lasts as long as the longer voice.
        let mut a = Session::new(scan(&dir).unwrap(), 5, Some((vec![vec![0.05; 88_200]], 44_100)));
        a.propose();
        a.accept();
        let comp = a.audition(Audition::Composition).unwrap();
        assert!((comp[0].len() as f64 / 48_000.0 - 2.0).abs() < 0.01);
        assert!(a.composition().unwrap()[0].len() < comp[0].len(), "Finish keeps the new voice only");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn edge_fades_are_raised_cosine_and_capped() {
        let mut ch = vec![vec![1.0f32; 10]];
        edge_fade(&mut ch, 100);
        assert_eq!(ch[0][0], 0.0);
        assert_eq!(ch[0][9], 0.0);
        assert!(ch[0][5] > 0.9);
    }
}
