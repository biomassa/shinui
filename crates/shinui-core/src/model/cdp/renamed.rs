//! Processes whose key changed, old to new (decided 2026-12-28): `renamed.json`, kept by
//! scripts/renamed_processes.py. What was saved under an old key (patches, chains, presets,
//! favourites, recent processes) is read as the new one. The node window reads the same file.

use std::collections::BTreeMap;
use std::sync::LazyLock;

static RENAMED: LazyLock<BTreeMap<String, String>> =
    LazyLock::new(|| serde_json::from_str(include_str!("renamed.json")).unwrap_or_default());

/// The key `key` goes by now: itself, unless the process was renamed.
pub fn current(key: &str) -> &str {
    RENAMED.get(key).map_or(key, String::as_str)
}

/// The keys `key` had before.
pub fn former(key: &str) -> impl Iterator<Item = &'static str> + '_ {
    RENAMED.iter().filter(move |(_, to)| *to == key).map(|(old, _)| old.as_str())
}

/// A saved list of keys under their current names, each once, in the same order.
pub fn current_list(keys: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(keys.len());
    for k in keys {
        let k = current(&k);
        if !out.iter().any(|o| o == k) {
            out.push(k.to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::graph::ProcessLookup;

    #[test]
    fn every_renamed_process_leads_to_one_in_the_catalog() {
        let map: BTreeMap<String, String> = serde_json::from_str(include_str!("renamed.json")).unwrap();
        let (catalog, _) = crate::model::cdp::catalog::CdpCatalog::load(None);
        for (old, new) in &map {
            assert!(catalog.process(old).is_none(), "{old} is in the catalog, so it is not a former name");
            assert!(catalog.process(new).is_some(), "{old} leads to {new}, which is not in the catalog");
        }
        assert_eq!(current("praat_filter_color_whisper_morph_2"), "praat_filter_color_whisper_morph");
        assert_eq!(current("blur_blur"), "blur_blur");
    }

    #[test]
    fn a_list_with_both_names_keeps_one() {
        let keys = ["praat_pitch_undertone_field_2", "blur_blur", "praat_pitch_undertone_field"].map(String::from).to_vec();
        assert_eq!(current_list(keys), ["praat_pitch_undertone_field", "blur_blur"]);
    }
}
