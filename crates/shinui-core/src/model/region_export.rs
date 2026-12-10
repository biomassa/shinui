//! Export Regions (M1′ B, tui-wave's `App::export_regions`): the audio between markers written as
//! separate WAV files `<base>-001.wav`, `<base>-002.wav`, … in one folder. Per region, in this
//! order: limit the length, normalize, fade in, fade out. Limiting first means normalize measures
//! the audio that is kept; fading last keeps the taper out of that measurement.

use std::path::{Path, PathBuf};

use super::document::{Document, Marker};
use super::dsp;
use super::io::{save_wav_with, BitDepth};

/// The optional steps; `None` = off.
#[derive(Debug, Clone, Copy, Default)]
pub struct RegionOptions {
    pub limit_length_ms: Option<f64>,
    pub normalize_db: Option<f32>,
    pub fade_in_ms: Option<f64>,
    pub fade_out_ms: Option<f64>,
}

/// The regions: `[0, m0), [m0, m1), …, [m_last, end)`, empty ones left out.
pub fn regions(doc: &Document) -> Vec<(usize, usize)> {
    let total = doc.len_samples();
    let mut bounds: Vec<usize> = doc.markers.iter().map(|m| m.position.min(total)).collect();
    bounds.sort_unstable();
    bounds.dedup();
    let mut all = vec![0];
    all.extend(bounds);
    all.push(total);
    all.windows(2).map(|w| (w[0], w[1])).filter(|(s, e)| s < e).collect()
}

/// The file name of region `i` (0-based).
pub fn region_file_name(base: &str, i: usize) -> String {
    format!("{base}-{:03}.wav", i + 1)
}

/// The files an export would write.
pub fn region_paths(doc: &Document, out_dir: &Path, base: &str) -> Vec<PathBuf> {
    (0..regions(doc).len()).map(|i| out_dir.join(region_file_name(base, i))).collect()
}

fn ms_to_samples(ms: f64, rate: u32) -> usize {
    (ms / 1000.0 * f64::from(rate)).round() as usize
}

/// Writes every region into `out_dir` (created if missing). Returns the files written.
pub fn export_regions(doc: &Document, out_dir: &Path, base: &str, depth: BitDepth, dither: bool, opts: RegionOptions) -> color_eyre::Result<Vec<PathBuf>> {
    std::fs::create_dir_all(out_dir)?;
    let rate = doc.sample_rate;
    let limit = opts.limit_length_ms.filter(|ms| *ms > 0.0).map(|ms| ms_to_samples(ms, rate).max(1));
    let fade_in = opts.fade_in_ms.map_or(0, |ms| ms_to_samples(ms.max(0.0), rate));
    let fade_out = opts.fade_out_ms.map_or(0, |ms| ms_to_samples(ms.max(0.0), rate));
    let mut written = Vec::new();
    for (i, (start, end)) in regions(doc).into_iter().enumerate() {
        let copy_end = limit.map_or(end, |n| (start + n).min(end));
        let len = copy_end - start;
        let mut channels: Vec<Vec<f32>> = doc.channels.iter().map(|c| c[start..copy_end].to_vec()).collect();
        // Markers strictly inside the region, rebased; none past the kept length.
        let markers: Vec<Marker> = doc
            .markers
            .iter()
            .filter(|m| m.position > start && m.position < copy_end)
            .map(|m| Marker { position: m.position - start, label: m.label.clone() })
            .collect();
        if let Some(db) = opts.normalize_db {
            if let Some(gain) = dsp::normalize_gain(dsp::peak(&channels), db) {
                channels.iter_mut().flatten().for_each(|s| *s *= gain);
            }
        }
        if fade_in > 0 {
            let n = fade_in.min(len);
            for ch in &mut channels {
                for (k, s) in ch[..n].iter_mut().enumerate() {
                    let t = k as f32 / n.max(1) as f32;
                    *s *= t * t;
                }
            }
        }
        if fade_out > 0 {
            let n = fade_out.min(len);
            for ch in &mut channels {
                let off = len - n;
                for (k, s) in ch[off..].iter_mut().enumerate() {
                    let t = k as f32 / n.max(1) as f32;
                    *s *= (1.0 - t) * (1.0 - t);
                }
            }
        }
        let region = Document { channels: channels.into(), sample_rate: rate, bits_per_sample: doc.bits_per_sample, markers, ..Document::default() };
        let path = out_dir.join(region_file_name(base, i));
        save_wav_with(&region, &path, depth, dither)?;
        written.push(path);
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc(len: usize, markers: &[usize]) -> Document {
        Document {
            channels: vec![(0..len).map(|i| ((i as f32) * 0.1).sin() * 0.25).collect()].into(),
            sample_rate: 1000,
            markers: markers.iter().map(|&p| Marker { position: p, label: "m".into() }).collect(),
            ..Document::default()
        }
    }

    #[test]
    fn regions_split_at_markers() {
        assert_eq!(regions(&doc(100, &[30, 60, 60, 100])), vec![(0, 30), (30, 60), (60, 100)]);
    }

    #[test]
    fn export_writes_each_region_normalized_on_its_own() {
        let dir = std::env::temp_dir().join(format!("shinui_regions_{}", std::process::id()));
        let d = doc(200, &[100]);
        let opts = RegionOptions { normalize_db: Some(0.0), limit_length_ms: Some(50.0), ..Default::default() };
        let files = export_regions(&d, &dir, "take", BitDepth::Float32, false, opts).unwrap();
        assert_eq!(files.len(), 2);
        let first = super::super::io::load_wav(&files[0]).unwrap();
        assert_eq!(first.len_samples(), 50, "the limit is applied");
        assert!((dsp::peak(&first.channels) - 1.0).abs() < 1e-3, "normalized to 0 dBFS");
        std::fs::remove_dir_all(&dir).ok();
    }
}
