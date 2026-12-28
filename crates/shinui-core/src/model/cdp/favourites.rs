//! The starred processes (decided 2026-12-28), in `$XDG_CONFIG_HOME/shinui/favourites.toml`: a
//! list of catalog keys in the order they were starred. Both windows show them.

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Default, Serialize, Deserialize)]
struct FavouritesFile {
    #[serde(default)]
    key: Vec<String>,
}

fn file_path() -> PathBuf {
    let config_home = std::env::var("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string())).join(".config")
    });
    config_home.join("shinui").join("favourites.toml")
}

pub fn load() -> Vec<String> {
    load_in(&file_path()).unwrap_or_default()
}

/// Stars or unstars `key`; the new list.
pub fn set(key: &str, on: bool) -> io::Result<Vec<String>> {
    set_in(&file_path(), key, on)
}

/// No file is an empty list; an unreadable one is an error, so `set` never overwrites it.
fn load_in(path: &Path) -> io::Result<Vec<String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => toml::from_str::<FavouritesFile>(&text).map(|f| super::renamed::current_list(f.key)).map_err(io::Error::other),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

fn set_in(path: &Path, key: &str, on: bool) -> io::Result<Vec<String>> {
    let mut keys = load_in(path)?;
    keys.retain(|k| k != key);
    if on {
        keys.push(key.to_string());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = toml::to_string_pretty(&FavouritesFile { key: keys.clone() }).map_err(io::Error::other)?;
    // Written beside and renamed, so a crash cannot leave half a list.
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)?;
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stars_are_kept_and_a_broken_file_is_not_overwritten() {
        let dir = std::env::temp_dir().join(format!("shinui-favourites-test-{}", std::process::id()));
        let path = dir.join("favourites.toml");
        assert_eq!(set_in(&path, "a", true).unwrap(), ["a"]);
        assert_eq!(set_in(&path, "b", true).unwrap(), ["a", "b"]);
        assert_eq!(set_in(&path, "b", true).unwrap(), ["a", "b"]);
        assert_eq!(set_in(&path, "a", false).unwrap(), ["b"]);
        assert_eq!(load_in(&path).unwrap(), ["b"]);
        std::fs::write(&path, "key = [").unwrap();
        assert!(set_in(&path, "c", true).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "key = [");
        std::fs::remove_dir_all(&dir).ok();
    }
}
