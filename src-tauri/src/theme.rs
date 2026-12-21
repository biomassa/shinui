//! Themes (decided 2026-12-21): the theme files and the saved theme for src/theme.ts, and a
//! "themes-changed" event to both windows when a theme file changes or shinui gets SIGUSR2.
//! A tool that writes a theme file from a template (Noctalia, a wallpaper tool) needs no signal:
//! the folder is watched. The signal is there for tools that send one anyway, as for Godoist.

use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use notify::{RecursiveMode, Watcher};
use shinui_core::config::{read_theme_files, theme_dir, Config, ThemeFileRaw};
use tauri::{AppHandle, Emitter};

#[tauri::command]
pub fn theme_files() -> Vec<ThemeFileRaw> {
    read_theme_files()
}

#[tauri::command]
pub fn theme_saved() -> String {
    Config::load().theme
}

#[tauri::command]
pub fn theme_save(name: String) {
    let mut c = Config::load();
    if c.theme != name {
        c.theme = name;
        c.save();
    }
}

/// Starts the folder watch and the SIGUSR2 handler. Each sends "themes-changed" to every
/// window; a burst of file events (a tool writing several files) gives one event.
pub fn watch(app: AppHandle) {
    let (tx, rx) = mpsc::channel::<()>();
    let dir = theme_dir();
    let parent = dir.parent().map(Path::to_path_buf);
    {
        let tx = tx.clone();
        std::thread::spawn(move || {
            let wanted = dir.clone();
            let (ev_tx, ev_rx) = mpsc::channel();
            let Ok(mut w) = notify::recommended_watcher(ev_tx) else { return };
            // The config folder too, so a theme folder made after the start is found.
            if let Some(p) = &parent {
                let _ = std::fs::create_dir_all(p);
                let _ = w.watch(p, RecursiveMode::NonRecursive);
            }
            let mut watching = w.watch(&wanted, RecursiveMode::NonRecursive).is_ok();
            for ev in ev_rx {
                let Ok(ev) = ev else { continue };
                if !ev.paths.iter().any(|p| p.starts_with(&wanted)) {
                    continue;
                }
                if !watching && wanted.is_dir() {
                    watching = w.watch(&wanted, RecursiveMode::NonRecursive).is_ok();
                }
                let _ = tx.send(());
            }
        });
    }
    #[cfg(unix)]
    {
        let tx = tx.clone();
        if let Ok(mut signals) = signal_hook::iterator::Signals::new([signal_hook::consts::SIGUSR2]) {
            std::thread::spawn(move || {
                for _ in signals.forever() {
                    let _ = tx.send(());
                }
            });
        }
    }
    std::thread::spawn(move || {
        while rx.recv().is_ok() {
            // Let the burst settle: a tool may write in several steps.
            std::thread::sleep(Duration::from_millis(150));
            while rx.try_recv().is_ok() {}
            let _ = app.emit("themes-changed", ());
        }
    });
}
