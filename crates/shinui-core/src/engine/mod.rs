//! The engine that runs every process in shinui: open buffers, jobs, the graph scheduler and the
//! node cache. See `docs/executor-design.md` for the design. It has no Tauri or UI dependency.
//!
//! Built in steps (PLAN.md, M1). So far: the buffer store, the graph model, the node cache, the worker pool, the spectral nodes and the scheduler.

pub mod apply;
pub mod backends;
pub mod buffers;
pub mod cache;
pub mod data;
pub mod exec;
pub mod forms;
pub mod pitch;
pub mod graph;
pub mod import;
pub mod messages;
pub mod patch;
pub mod pool;
pub mod preset_port;
pub mod scheduler;
pub mod spectral;
pub mod value;

pub use buffers::{Buffer, BufferId, BufferStore};
pub use scheduler::{Engine, EngineConfig, EngineEvent, RenderRequest, SpliceInfo};
