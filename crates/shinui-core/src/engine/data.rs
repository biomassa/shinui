//! Pitch curves and formant data that belong to an open file (M1′ L, decided 2026-12-10): the
//! rows under a file in OPEN. Kept beside the `BufferStore`, so the scheduler can read them as
//! node inputs and an Output can add to them.

use crate::engine::buffers::BufferId;
use crate::model::curve::PitchCurve;
use crate::model::curve_history::CurveHistory;
use crate::model::formant::FormantBufferKind;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
#[serde(transparent)]
pub struct DataId(pub u64);

/// What a data row holds.
pub enum DataContent {
    /// A pitch curve with its own undo history.
    Curve { curve: PitchCurve, history: CurveHistory },
    /// CDP formant data (`formants get`) or one frozen instant of it (`oneform get`): opaque
    /// bytes, view only.
    Formants { kind: FormantBufferKind, bytes: Vec<u8> },
}

pub struct DataItem {
    pub id: DataId,
    /// The file it was extracted from (or loaded under). `None`: a row of its own.
    pub parent: Option<BufferId>,
    /// Where its time 0 sits in the parent, in seconds (the selection's start).
    pub start_secs: f64,
    pub name: String,
    pub content: DataContent,
    /// Bumped on every change, for caches and the UI.
    pub generation: u64,
}

impl DataItem {
    pub fn curve(&self) -> Option<&PitchCurve> {
        match &self.content {
            DataContent::Curve { curve, .. } => Some(curve),
            DataContent::Formants { .. } => None,
        }
    }

    pub fn formants(&self) -> Option<(FormantBufferKind, &[u8])> {
        match &self.content {
            DataContent::Formants { kind, bytes } => Some((*kind, bytes)),
            DataContent::Curve { .. } => None,
        }
    }
}

#[derive(Default)]
pub struct DataStore {
    items: Vec<DataItem>,
    next_id: u64,
}

impl DataStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, parent: Option<BufferId>, start_secs: f64, name: impl Into<String>, content: DataContent) -> DataId {
        self.next_id += 1;
        let id = DataId(self.next_id);
        self.items.push(DataItem { id, parent, start_secs, name: name.into(), content, generation: 0 });
        id
    }

    pub fn insert_curve(&mut self, parent: Option<BufferId>, start_secs: f64, curve: PitchCurve) -> DataId {
        let name = curve.name.clone();
        self.insert(parent, start_secs, name, DataContent::Curve { curve, history: CurveHistory::new() })
    }

    pub fn get(&self, id: DataId) -> Option<&DataItem> {
        self.items.iter().find(|d| d.id == id)
    }

    pub fn get_mut(&mut self, id: DataId) -> Option<&mut DataItem> {
        self.items.iter_mut().find(|d| d.id == id)
    }

    pub fn remove(&mut self, id: DataId) -> Option<DataItem> {
        let i = self.items.iter().position(|d| d.id == id)?;
        Some(self.items.remove(i))
    }

    /// Every row, in insertion order.
    pub fn iter(&self) -> impl Iterator<Item = &DataItem> {
        self.items.iter()
    }

    /// The rows under `parent`.
    pub fn children(&self, parent: BufferId) -> Vec<DataId> {
        self.items.iter().filter(|d| d.parent == Some(parent)).map(|d| d.id).collect()
    }

    /// Moves every row of `from` under `to` (a streamed Save As reopens its file as a new
    /// buffer).
    pub fn reparent(&mut self, from: BufferId, to: BufferId) {
        for d in self.items.iter_mut().filter(|d| d.parent == Some(from)) {
            d.parent = Some(to);
        }
    }

    /// The newest formant data (not a snapshot) under `parent` that covers `secs` (seconds in
    /// the parent), for Freeze Snapshot at Cursor.
    pub fn formants_covering(&self, parent: BufferId, secs: f64) -> Option<DataId> {
        self.items.iter().rev().find_map(|d| {
            let DataContent::Formants { kind: FormantBufferKind::Formant, bytes } = &d.content else { return None };
            if d.parent != Some(parent) {
                return None;
            }
            let len = crate::model::formant::read_formant_duration_secs(bytes)?;
            (secs >= d.start_secs && secs <= d.start_secs + len).then_some(d.id)
        })
    }
}

/// A row's name for something extracted from `stem` ("voice pitch", "voice formants").
pub fn extracted_name(stem: &str, what: &str) -> String {
    format!("{stem} {what}")
}

/// A snapshot's name: "<stem> @ 0:03.2" (minutes, seconds to a tenth).
pub fn snapshot_name(stem: &str, secs: f64) -> String {
    let tenths = (secs.max(0.0) * 10.0).round() as u64;
    let (m, rest) = (tenths / 600, tenths % 600);
    format!("{stem} @ {m}:{:02}.{}", rest / 10, rest % 10)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_names_read_as_minutes_seconds_tenths() {
        assert_eq!(snapshot_name("voice", 3.24), "voice @ 0:03.2");
        assert_eq!(snapshot_name("voice", 75.96), "voice @ 1:16.0");
    }

    #[test]
    fn rows_follow_their_parent() {
        let mut s = DataStore::new();
        let a = s.insert_curve(Some(BufferId(1)), 0.0, PitchCurve::new("a", vec![(0.0, 220.0)]));
        let b = s.insert_curve(Some(BufferId(2)), 0.0, PitchCurve::new("b", vec![]));
        assert_eq!(s.children(BufferId(1)), vec![a]);
        s.reparent(BufferId(1), BufferId(3));
        assert_eq!(s.children(BufferId(3)), vec![a]);
        assert!(s.remove(b).is_some() && s.get(b).is_none());
    }
}
