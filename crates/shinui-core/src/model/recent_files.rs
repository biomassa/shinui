//! The 10 audio files last opened or saved under a new name (decided 2026-12-28), most recent
//! first, in `$XDG_CONFIG_HOME/shinui/recent_files.toml`. File ▸ Open Recent lists them.

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

const MAX: usize = 10;

#[derive(Default, Serialize, Deserialize)]
struct RecentFiles {
    #[serde(default)]
    path: Vec<String>,
}

fn file_path() -> PathBuf {
    let config_home = std::env::var("XDG_CONFIG_HOME").map(PathBuf::from).unwrap_or_else(|_| {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".to_string())).join(".config")
    });
    config_home.join("shinui").join("recent_files.toml")
}

/// The files that are there now. A missing one stays remembered (a drive that is not plugged in).
pub fn load() -> Vec<String> {
    existing(load_in(&file_path()))
}

pub fn record(file: &str) -> io::Result<()> {
    record_in(&file_path(), file)
}

pub fn clear() -> io::Result<()> {
    write_in(&file_path(), Vec::new())
}

fn existing(mut list: Vec<String>) -> Vec<String> {
    list.retain(|p| Path::new(p).is_file());
    list
}

fn load_in(path: &Path) -> Vec<String> {
    std::fs::read_to_string(path).ok().and_then(|t| toml::from_str::<RecentFiles>(&t).ok()).unwrap_or_default().path
}

fn record_in(path: &Path, file: &str) -> io::Result<()> {
    let mut list = load_in(path);
    list.retain(|p| p != file);
    list.insert(0, file.to_string());
    list.truncate(MAX);
    write_in(path, list)
}

fn write_in(path: &Path, list: Vec<String>) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = toml::to_string_pretty(&RecentFiles { path: list }).map_err(io::Error::other)?;
    // Written beside and renamed, so a crash cannot leave half a list.
    let tmp = path.with_extension("toml.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_last_ten_and_hides_missing_files_without_forgetting_them() {
        let dir = std::env::temp_dir().join(format!("shinui-recent-files-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let list = dir.join("recent_files.toml");
        let name = |i: usize| dir.join(format!("{i}.wav")).display().to_string();
        for i in 0..12 {
            std::fs::write(name(i), "").unwrap();
            record_in(&list, &name(i)).unwrap();
        }
        record_in(&list, &name(5)).unwrap();
        let want: Vec<String> = [5, 11, 10, 9, 8, 7, 6, 4, 3, 2].map(name).to_vec();
        assert_eq!(load_in(&list), want);
        std::fs::remove_file(name(5)).unwrap();
        assert_eq!(existing(load_in(&list)), want[1..]);
        std::fs::write(name(5), "").unwrap();
        assert_eq!(existing(load_in(&list)), want);
        write_in(&list, Vec::new()).unwrap();
        assert!(load_in(&list).is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }
}
