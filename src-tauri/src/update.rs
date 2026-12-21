// Help ▸ Check for updates, and the daily check at start (user, 2026-12-21).
//
// A release build (SHINUI_RELEASE set by the Release workflow) compares its version with the
// latest GitHub release. A source build compares its checkout: a release whose tag is not in
// HEAD's history is newer. Update opens a terminal that runs the one-line installer (release)
// or `git pull --ff-only && ./install.sh` (source). `curl` does the HTTP, as in the installers,
// so no TLS stack is added to the app.

use std::path::{Path, PathBuf};
use std::process::Command;

const REPO: &str = "biomassa/shinui";
const ONE_LINER: &str = "https://github.com/biomassa/shinui/releases/latest/download/install-shinui.sh";

fn is_release() -> bool {
    option_env!("SHINUI_RELEASE").is_some()
}

/// The source checkout this binary was built from, if it is still there.
fn checkout() -> Option<PathBuf> {
    let root = Path::new(shinui_core::REPO_ROOT);
    root.join(".git").exists().then(|| root.to_path_buf())
}

#[derive(serde::Serialize)]
pub struct UpdateInfo {
    /// False when there is neither a release build nor a checkout: nothing to check against.
    available: bool,
    current: String,
}

#[tauri::command]
pub fn update_info() -> UpdateInfo {
    UpdateInfo { available: is_release() || checkout().is_some(), current: env!("CARGO_PKG_VERSION").into() }
}

#[derive(serde::Serialize)]
pub struct UpdateCheck {
    latest: String,
    newer: bool,
}

#[tauri::command]
pub async fn update_check() -> Result<UpdateCheck, String> {
    tauri::async_runtime::spawn_blocking(check).await.map_err(|e| e.to_string())?
}

fn check() -> Result<UpdateCheck, String> {
    let out = Command::new("curl")
        .args(["-fsSL", "--max-time", "15", "-H", "Accept: application/vnd.github+json"])
        .arg(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .output()
        .map_err(|e| format!("could not run curl: {e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let err = err.trim().trim_start_matches("curl: ");
        // GitHub answers 404 when the repository has no published release.
        return Err(if err.contains("error: 404") {
            "no published release".into()
        } else if err.is_empty() {
            "no answer from GitHub".into()
        } else {
            err.to_string()
        });
    }
    let json: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let tag = json["tag_name"].as_str().ok_or("no release found")?.to_string();
    let latest = tag.trim_start_matches('v').to_string();
    let newer = if is_release() {
        newer_than(&latest, env!("CARGO_PKG_VERSION"))
    } else if let Some(root) = checkout() {
        !in_history(&root, &tag)?
    } else {
        false
    };
    Ok(UpdateCheck { latest, newer })
}

/// Whether version `a` is above `b`, by numeric parts ("0.1.10" > "0.1.9").
fn newer_than(a: &str, b: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> { v.split(['.', '-']).map_while(|p| p.parse().ok()).collect() };
    parts(a) > parts(b)
}

/// Whether the release tag is already in the checkout's HEAD.
fn in_history(root: &Path, tag: &str) -> Result<bool, String> {
    let git = |args: &[&str]| Command::new("git").arg("-C").arg(root).args(args).output().map_err(|e| format!("could not run git: {e}"));
    let fetch = git(&["fetch", "-q", "--no-tags", "origin", "tag", tag])?;
    if !fetch.status.success() {
        return Err(String::from_utf8_lossy(&fetch.stderr).trim().to_string());
    }
    Ok(git(&["merge-base", "--is-ancestor", tag, "HEAD"])?.status.success())
}

#[tauri::command]
pub fn update_run() -> Result<(), String> {
    let command = if is_release() {
        format!("curl -fsSL {ONE_LINER} | bash")
    } else {
        let root = checkout().ok_or("no source checkout")?;
        format!("cd {} && git pull --ff-only && ./install.sh", shell_quote(&root.to_string_lossy()))
    };
    let script = format!(
        "#!/usr/bin/env bash\n{command}\necho\necho 'Quit shinui and open it again to use the new version.'\nread -r -p 'Press Enter to close this window.' _\n"
    );
    let dir = shinui_core::config::data_home();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("update.sh");
    std::fs::write(&path, script).map_err(|e| e.to_string())?;
    open_terminal(&path)
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

#[cfg(target_os = "macos")]
fn open_terminal(script: &Path) -> Result<(), String> {
    let cmd = format!("bash {}", shell_quote(&script.to_string_lossy()));
    let apple = format!("tell application \"Terminal\"\nactivate\ndo script \"{}\"\nend tell", cmd.replace('\\', "\\\\").replace('"', "\\\""));
    Command::new("osascript").arg("-e").arg(apple).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
fn open_terminal(script: &Path) -> Result<(), String> {
    let script = script.to_string_lossy().to_string();
    let mut tried = Vec::new();
    let user = std::env::var("TERMINAL").ok().filter(|t| !t.trim().is_empty());
    let candidates = user.iter().map(String::as_str).chain([
        "x-terminal-emulator", "foot", "kitty", "alacritty", "wezterm", "ghostty", "gnome-terminal", "konsole", "xfce4-terminal", "xterm",
    ]);
    for term in candidates {
        let name = Path::new(term).file_name().and_then(|n| n.to_str()).unwrap_or(term);
        let args: Vec<&str> = match name {
            "foot" | "kitty" => vec!["bash", &script],
            "wezterm" => vec!["start", "--", "bash", &script],
            "gnome-terminal" => vec!["--", "bash", &script],
            "xfce4-terminal" => vec!["-x", "bash", &script],
            _ => vec!["-e", "bash", &script],
        };
        match Command::new(term).args(&args).spawn() {
            Ok(_) => return Ok(()),
            Err(_) => tried.push(term.to_string()),
        }
    }
    Err(format!("no terminal found (tried {})", tried.join(", ")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_compare_by_number() {
        assert!(newer_than("0.1.10", "0.1.9"));
        assert!(newer_than("0.2.0", "0.1.9"));
        assert!(!newer_than("0.1.1", "0.1.1"));
        assert!(!newer_than("0.1.0", "0.1.1"));
    }

    #[test]
    fn quoting_survives_an_apostrophe() {
        assert_eq!(shell_quote("/a/b's"), r"'/a/b'\''s'");
    }
}
