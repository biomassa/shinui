//! The non-UI half of shinui, carried over from tui-wave: the editing model and undo history,
//! the commands, the audio engine, and the CDP, Praat and Airwindows backends.
//!
//! Nothing here depends on a UI toolkit. The Tauri app (`src-tauri`) is one consumer.

pub mod airwindows;
pub mod audio;
pub mod cdp;
pub mod commands;
pub mod config;
pub mod engine;
pub mod model;
pub mod praat;

/// The repository root (where `third_party/`, `docs/` and `cdp/` live), two levels above this
/// crate's manifest. tui-wave was a single crate at the root and used `CARGO_MANIFEST_DIR`
/// directly; here the core sits in `crates/shinui-core`.
pub const REPO_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
