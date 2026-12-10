//! Scala (.scl) scales for the Scala Scale Auralizer (decided 2026-12-10).
//!
//! shinui bundles a few scales, written from step sizes and ratios (no licence question), and
//! the user can add their own files. A scale param's value is either `bundled:<file>` or an
//! absolute path to a user's .scl file.

/// (file name, name shown in the drop-down, file text).
pub const BUNDLED: &[(&str, &str, &str)] = &[
    ("12-edo.scl", "12-EDO", include_str!("../../resources/scl/12-edo.scl")),
    ("19-edo.scl", "19-EDO", include_str!("../../resources/scl/19-edo.scl")),
    ("22-edo.scl", "22-EDO", include_str!("../../resources/scl/22-edo.scl")),
    ("31-edo.scl", "31-EDO", include_str!("../../resources/scl/31-edo.scl")),
    ("just-5-limit-12.scl", "Just 5-limit (12)", include_str!("../../resources/scl/just-5-limit-12.scl")),
    ("pythagorean-12.scl", "Pythagorean (12)", include_str!("../../resources/scl/pythagorean-12.scl")),
    ("just-7-limit-7.scl", "Just 7-limit (7)", include_str!("../../resources/scl/just-7-limit-7.scl")),
    ("partch-43.scl", "Partch 43", include_str!("../../resources/scl/partch-43.scl")),
];

pub const BUNDLED_PREFIX: &str = "bundled:";

/// The bytes of the scale a param value names, or an error to show.
pub fn read_scale(value: &str) -> Result<Vec<u8>, String> {
    if let Some(file) = value.strip_prefix(BUNDLED_PREFIX) {
        return BUNDLED
            .iter()
            .find(|(f, _, _)| *f == file)
            .map(|(_, _, text)| text.as_bytes().to_vec())
            .ok_or_else(|| format!("no bundled scale {file}"));
    }
    if value.is_empty() {
        return Err("no scale chosen".into());
    }
    std::fs::read(value).map_err(|e| format!("can't read {value}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every bundled file parses the way Scala defines it: description, count, then that many
    /// pitches, ascending, the last one the 2/1 period. Cents carry a decimal point (a bare
    /// integer is a ratio).
    #[test]
    fn bundled_scales_are_well_formed() {
        for (file, name, text) in BUNDLED {
            let lines: Vec<&str> = text.lines().filter(|l| !l.starts_with('!')).collect();
            assert_eq!(lines[0], *name, "{file}: description is the drop-down name");
            let count: usize = lines[1].trim().parse().unwrap();
            let pitches = &lines[2..];
            assert_eq!(pitches.len(), count, "{file}");
            let cents: Vec<f64> = pitches
                .iter()
                .map(|p| {
                    let p = p.trim();
                    if p.contains('.') {
                        p.parse().unwrap()
                    } else {
                        let (n, d) = p.split_once('/').unwrap();
                        1200.0 * (n.parse::<f64>().unwrap() / d.parse::<f64>().unwrap()).log2()
                    }
                })
                .collect();
            assert!(cents.windows(2).all(|w| w[0] < w[1]), "{file}: ascending");
            assert!((cents.last().unwrap() - 1200.0).abs() < 1e-9, "{file}: ends on 2/1");
            assert!(cents[0] > 0.0, "{file}");
        }
    }

    #[test]
    fn read_scale_resolves_bundled_and_rejects_empty() {
        assert!(read_scale("bundled:31-edo.scl").unwrap().starts_with(b"! 31-edo.scl"));
        assert!(read_scale("").is_err());
        assert!(read_scale("bundled:nope.scl").is_err());
    }
}
