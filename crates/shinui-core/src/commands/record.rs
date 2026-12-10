//! A take recorded into an open buffer: "Insert at cursor" or "Replace selection"
//! (PLAN.md M1′ N, decided 2026-12-10). One undo step; afterwards the take is selected.

use std::sync::Arc;

use crate::model::command::Command;
use crate::model::document::{Document, Marker};
use crate::model::selection::Selection;

#[derive(Debug)]
pub struct RecordCommand {
    at: usize,
    /// End of the replaced range; `at` for an insert.
    end: usize,
    data: Arc<Vec<Vec<f32>>>,
    inserted_len: usize,
    /// Markers dropped while recording, in take frames.
    take_markers: Vec<usize>,
    removed: Vec<Vec<f32>>,
    before: Option<(Vec<Marker>, Vec<usize>, Option<Selection>, usize)>,
}

impl RecordCommand {
    pub fn new(range: std::ops::Range<usize>, data: impl Into<Arc<Vec<Vec<f32>>>>, take_markers: Vec<usize>) -> Self {
        let data = data.into();
        let inserted_len = data.first().map_or(0, Vec::len);
        Self { at: range.start, end: range.end.max(range.start), data, inserted_len, take_markers, removed: Vec::new(), before: None }
    }
}

impl Command for RecordCommand {
    fn execute(&mut self, doc: &mut Document) {
        self.before = Some((doc.markers.clone(), doc.head_tail_marks.clone(), doc.selection, doc.cursor));
        let end = self.end.min(doc.len_samples());
        let at = self.at.min(end);
        self.at = at;
        self.end = end;
        self.removed = doc.remove_range(at..end);
        let data = std::mem::take(&mut self.data);
        doc.insert_range(at, &data);
        for &m in &self.take_markers {
            let position = at + m.min(self.inserted_len);
            if !doc.markers.iter().any(|x| x.position == position) {
                let label = format!("Marker {}", doc.markers.len() + 1);
                let i = doc.markers.partition_point(|x| x.position < position);
                doc.markers.insert(i, Marker { position, label });
            }
        }
        doc.selection = (self.inserted_len > 0).then_some(Selection { start: at, end: at + self.inserted_len });
        doc.cursor = at;
        doc.dirty = true;
    }

    fn undo(&mut self, doc: &mut Document) {
        self.data = Arc::new(doc.remove_range(self.at..self.at + self.inserted_len));
        let removed = std::mem::take(&mut self.removed);
        doc.insert_range(self.at, &removed);
        if let Some((markers, ht, sel, cursor)) = self.before.take() {
            doc.markers = markers;
            doc.head_tail_marks = ht;
            doc.selection = sel;
            doc.cursor = cursor;
        }
        doc.dirty = true;
    }

    fn stored_bytes(&self) -> usize {
        crate::model::command::sample_bytes(&self.data) + crate::model::command::sample_bytes(&self.removed)
    }

    fn is_noop(&self) -> bool {
        self.inserted_len == 0 && self.removed.first().is_none_or(Vec::is_empty)
    }

    fn label(&self) -> &str {
        "Record"
    }
}

pub fn record_command(range: std::ops::Range<usize>, data: impl Into<Arc<Vec<Vec<f32>>>>, take_markers: Vec<usize>) -> Box<dyn Command> {
    Box::new(RecordCommand::new(range, data, take_markers))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn doc() -> Document {
        Document { channels: vec![vec![1.0, 2.0, 3.0, 4.0]].into(), sample_rate: 10, ..Document::default() }
    }

    #[test]
    fn replace_selects_the_take_and_undoes_in_one_step() {
        let mut d = doc();
        d.markers.push(Marker { position: 3, label: "a".into() });
        let mut c = RecordCommand::new(1..3, vec![vec![9.0, 9.0, 9.0]], vec![1]);
        c.execute(&mut d);
        assert_eq!(d.channels[0], vec![1.0, 9.0, 9.0, 9.0, 4.0]);
        assert_eq!(d.selection.map(|s| (s.start, s.end)), Some((1, 4)));
        assert!(d.markers.iter().any(|m| m.position == 2), "take marker at its place in the buffer");
        c.undo(&mut d);
        assert_eq!(d.channels[0], vec![1.0, 2.0, 3.0, 4.0]);
        assert_eq!(d.markers, vec![Marker { position: 3, label: "a".into() }]);
        c.execute(&mut d);
        assert_eq!(d.channels[0], vec![1.0, 9.0, 9.0, 9.0, 4.0], "redo");
    }

    #[test]
    fn insert_keeps_everything() {
        let mut d = doc();
        let mut c = RecordCommand::new(2..2, vec![vec![7.0]], vec![]);
        c.execute(&mut d);
        assert_eq!(d.channels[0], vec![1.0, 2.0, 7.0, 3.0, 4.0]);
        assert!(!c.is_noop());
    }
}
