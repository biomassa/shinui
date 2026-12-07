//! The engine that runs every process in shinui: open buffers, jobs, the graph scheduler and the
//! node cache. See `docs/executor-design.md` for the design. It has no Tauri or UI dependency.
//!
//! Built in steps (PLAN.md, M1). So far: the buffer store, the graph model, the node cache and the worker pool.

pub mod backends;
pub mod buffers;
pub mod cache;
pub mod graph;
pub mod pool;

pub use buffers::{Buffer, BufferId, BufferStore};
