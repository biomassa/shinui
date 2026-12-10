//! Open audio buffers: stable IDs, per-buffer undo, and an edit generation.
//!
//! **Why IDs and not indices.** Jobs run in the background while the user opens, closes and
//! switches buffers. A job that remembered "buffer 2" would deliver into whatever sits at index 2
//! when it finishes. A [`BufferId`] is never reused within a session, so a result for a closed
//! buffer finds nothing instead of the wrong buffer.
//!
//! **Why a generation.** A job snapshots a buffer's selection and generation when it starts. Its
//! result may be spliced back only if the generation is unchanged; otherwise the audio has moved
//! under it and the UI asks what to do (design note §7). So the generation counts **sample
//! changes** only: edits, undo, redo, splices and reloads. Moving the selection or the cursor, or
//! editing markers, does not change it.
//!
//! The generation can only be kept honest if every sample change goes through [`Buffer`]'s
//! methods, so the document is not handed out mutably except through
//! [`Buffer::edit_samples`] (which counts) and [`Buffer::view_mut`] (which is documented as
//! not for samples).

use serde::{Deserialize, Serialize};

use crate::model::command::Command;
use crate::model::document::Document;
use crate::model::history::History;
use crate::model::waveform_cache::WaveformCache;

/// A buffer's identity for the whole session. Never reused, even after the buffer is closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct BufferId(pub u64);

/// One open buffer: its document, its own undo history, and its generation.
pub struct Buffer {
    id: BufferId,
    doc: Document,
    history: History,
    generation: u64,
    /// The min/max pyramid per source channel, rebuilt with every sample change, so whoever
    /// reads the samples under the store's lock also reads a matching pyramid.
    caches: Vec<WaveformCache>,
    /// The name shown for a buffer with no file yet (a process result).
    name: Option<String>,
}

impl Buffer {
    pub fn id(&self) -> BufferId {
        self.id
    }

    pub fn doc(&self) -> &Document {
        &self.doc
    }

    /// The name to show: the file's name if it has one, else the name it was given.
    pub fn display_name(&self) -> String {
        match (&self.doc.path, &self.name) {
            (Some(p), _) => p.file_name().map_or_else(|| p.display().to_string(), |n| n.to_string_lossy().into_owned()),
            (None, Some(n)) => n.clone(),
            (None, None) => String::new(),
        }
    }

    /// The name without a file extension (for naming results after their source).
    pub fn stem(&self) -> String {
        match (&self.doc.path, &self.name) {
            (Some(p), _) => p.file_stem().map_or_else(|| p.display().to_string(), |n| n.to_string_lossy().into_owned()),
            (None, Some(n)) => n.clone(),
            (None, None) => String::new(),
        }
    }

    pub fn set_name(&mut self, name: impl Into<String>) {
        self.name = Some(name.into());
    }

    /// Counts sample changes; see the module documentation.
    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn history(&self) -> &History {
        &self.history
    }

    /// The waveform pyramid, one per source channel (index with `Document::source_channel`).
    pub fn caches(&self) -> &[WaveformCache] {
        &self.caches
    }

    /// Applies an undoable command. Returns `false`, and leaves the generation alone, when the
    /// command changed nothing (`Command::is_noop`).
    pub fn apply(&mut self, cmd: Box<dyn Command>) -> bool {
        let kept = self.history.apply(cmd, &mut self.doc);
        if kept {
            self.bump();
        }
        kept
    }

    /// Applies an undoable command that changes marks only (markers, head/tail marks), not
    /// samples: the generation stays, so results rendered from this buffer stay valid.
    pub fn apply_marks(&mut self, cmd: Box<dyn Command>) -> bool {
        self.history.apply(cmd, &mut self.doc)
    }

    /// Undoes the last command. Returns `false` when there was nothing to undo.
    pub fn undo(&mut self) -> bool {
        let done = self.history.undo(&mut self.doc);
        if done {
            self.bump();
        }
        done
    }

    /// Redoes the last undone command. Returns `false` when there was nothing to redo.
    pub fn redo(&mut self) -> bool {
        let done = self.history.redo(&mut self.doc);
        if done {
            self.bump();
        }
        done
    }

    /// A sample change that is not an undoable command (for example a reload from disk, which
    /// also starts a fresh history). Always counts as a change.
    pub fn edit_samples<R>(&mut self, f: impl FnOnce(&mut Document, &mut History) -> R) -> R {
        let out = f(&mut self.doc, &mut self.history);
        self.bump();
        out
    }

    /// Mutable access for **view state only**: selection, cursor, markers, head/tail marks,
    /// path, dirty flag. Changing samples through this breaks the stale-result check, because
    /// the generation does not move.
    pub fn view_mut(&mut self) -> &mut Document {
        &mut self.doc
    }

    fn bump(&mut self) {
        self.generation += 1;
        // A streamed buffer's summary is built from disk once and indexed by source channel, so
        // its only edit (removing channels, a channel-map change) leaves it valid.
        if !self.doc.is_streaming() {
            self.caches = WaveformCache::build_all(&self.doc.channels[..]);
        }
    }

    /// A streamed buffer's summary, built from disk after it was opened (M1′ J).
    pub fn set_caches(&mut self, caches: Vec<WaveformCache>) {
        self.caches = caches;
    }
}

/// The open buffers, in the order they were opened.
#[derive(Default)]
pub struct BufferStore {
    next_id: u64,
    buffers: Vec<Buffer>,
}

impl BufferStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a buffer with a fresh history and returns its new ID.
    pub fn insert(&mut self, doc: Document) -> BufferId {
        self.insert_with_history(doc, History::new())
    }

    /// Adds a buffer with the given history (for example one with a byte budget).
    pub fn insert_with_history(&mut self, doc: Document, history: History) -> BufferId {
        self.next_id += 1;
        let id = BufferId(self.next_id);
        let caches = WaveformCache::build_all(&doc.channels[..]);
        self.buffers.push(Buffer { id, doc, history, generation: 0, caches, name: None });
        id
    }

    /// A streamed document, opened before its summary exists (it arrives through
    /// `Buffer::set_caches`); until then the buffer has no caches.
    pub fn insert_streamed(&mut self, doc: Document, history: History) -> BufferId {
        self.next_id += 1;
        let id = BufferId(self.next_id);
        self.buffers.push(Buffer { id, doc, history, generation: 0, caches: Vec::new(), name: None });
        id
    }

    pub fn get(&self, id: BufferId) -> Option<&Buffer> {
        self.buffers.iter().find(|b| b.id == id)
    }

    pub fn get_mut(&mut self, id: BufferId) -> Option<&mut Buffer> {
        self.buffers.iter_mut().find(|b| b.id == id)
    }

    /// Closes a buffer and hands it back. `None` if no open buffer has this ID.
    pub fn remove(&mut self, id: BufferId) -> Option<Buffer> {
        let i = self.buffers.iter().position(|b| b.id == id)?;
        Some(self.buffers.remove(i))
    }

    /// The open buffers in open order.
    pub fn iter(&self) -> impl Iterator<Item = &Buffer> {
        self.buffers.iter()
    }

    pub fn ids(&self) -> Vec<BufferId> {
        self.buffers.iter().map(|b| b.id).collect()
    }

    pub fn len(&self) -> usize {
        self.buffers.len()
    }

    pub fn is_empty(&self) -> bool {
        self.buffers.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::document::Channels;

    fn doc(samples: &[f32]) -> Document {
        Document { channels: Channels::from(vec![samples.to_vec()]), sample_rate: 48_000, ..Document::default() }
    }

    #[derive(Debug)]
    struct Add(f32);
    impl Command for Add {
        fn execute(&mut self, doc: &mut Document) {
            doc.channels[0][0] += self.0;
        }
        fn undo(&mut self, doc: &mut Document) {
            doc.channels[0][0] -= self.0;
        }
        fn label(&self) -> &str {
            "Add"
        }
        fn is_noop(&self) -> bool {
            self.0 == 0.0
        }
    }

    #[test]
    fn ids_are_never_reused_after_a_close() {
        let mut store = BufferStore::new();
        let a = store.insert(doc(&[0.0]));
        let b = store.insert(doc(&[0.0]));
        assert!(store.remove(a).is_some());
        let c = store.insert(doc(&[0.0]));
        assert_ne!(c, a);
        assert_ne!(c, b);
        assert!(store.get(a).is_none(), "a closed ID finds nothing, not another buffer");
        assert_eq!(store.ids(), vec![b, c], "open order is kept");
    }

    #[test]
    fn sample_changes_move_the_generation() {
        let mut store = BufferStore::new();
        let id = store.insert(doc(&[0.0, 0.0]));
        let buf = store.get_mut(id).unwrap();
        assert_eq!(buf.generation(), 0);
        assert!(buf.apply(Box::new(Add(1.0))));
        assert_eq!(buf.generation(), 1);
        assert!(buf.undo());
        assert_eq!(buf.generation(), 2, "undo is a sample change too");
        assert!(buf.redo());
        assert_eq!(buf.generation(), 3);
        buf.edit_samples(|d, _| d.channels[0][1] = 0.5);
        assert_eq!(buf.generation(), 4);
        assert_eq!(buf.caches()[0].peak(), 1.0, "the pyramid follows the samples");
        assert_eq!(&buf.doc().channels[0][..], &[1.0, 0.5]);
    }

    #[test]
    fn view_changes_and_noops_leave_the_generation_alone() {
        let mut store = BufferStore::new();
        let id = store.insert(doc(&[0.0, 0.0]));
        let buf = store.get_mut(id).unwrap();
        buf.view_mut().cursor = 1;
        assert!(!buf.apply(Box::new(Add(0.0))), "a no-op command is not kept");
        assert!(!buf.undo(), "nothing to undo");
        assert!(!buf.redo(), "nothing to redo");
        assert_eq!(buf.generation(), 0);
    }

    #[test]
    fn each_buffer_has_its_own_history() {
        let mut store = BufferStore::new();
        let a = store.insert(doc(&[0.0]));
        let b = store.insert(doc(&[0.0]));
        store.get_mut(a).unwrap().apply(Box::new(Add(1.0)));
        assert!(!store.get_mut(b).unwrap().undo(), "b's history is empty");
        assert!(store.get_mut(a).unwrap().undo());
        assert_eq!(store.get(a).unwrap().doc().channels[0][0], 0.0);
        assert_eq!(store.get(b).unwrap().generation(), 0);
    }
}
