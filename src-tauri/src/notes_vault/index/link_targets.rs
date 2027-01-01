//! Desktop-only projection. The shared NotesSnapshot stays backwards compatible.
use super::{
    super::{validate_icon, validate_opaque_id, MAX_TITLE_CHARS},
    bounds::CompleteIndex,
    NoteSummary, NotesSnapshot, MAX_NOTES,
};
use serde::Serialize;
use std::collections::HashMap;

// Allow a second page across notebooks without multiplying the response by
// MAX_NOTEBOOKS. IDs, title, icon and visible snippet are independently bounded.
pub(super) const MAX_LINK_TARGETS: usize = 2 * MAX_NOTES;
const MAX_SNIPPET_CHARS: usize = 96;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotesListing {
    #[serde(flatten)]
    pub(super) snapshot: NotesSnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    link_targets: Option<Vec<LinkTarget>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LinkTarget {
    id: String,
    notebook_id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    snippet: Option<String>,
}

impl LinkTarget {
    pub(super) fn from_summary(note: &NoteSummary) -> Option<Self> {
        // File-backed data may predate validation. Never truncate a title or
        // advertise an ID that cannot be represented by zicode-note://.
        let id = validate_opaque_id(&note.id).ok()?;
        let notebook_id = validate_opaque_id(&note.notebook_id).ok()?;
        if id != note.id
            || notebook_id != note.notebook_id
            || note.title.chars().nth(MAX_TITLE_CHARS).is_some()
            || note.title.trim().is_empty()
        {
            return None;
        }
        let icon = note.icon.as_ref().filter(|s| s.len() <= 32).cloned();
        Some(Self {
            id,
            notebook_id,
            title: note.title.clone(),
            icon: validate_icon(icon).ok().flatten(),
            snippet: None,
        })
    }
}

impl NotesListing {
    pub(super) fn new(snapshot: NotesSnapshot, targets: CompleteIndex<LinkTarget>) -> Self {
        let link_targets = snapshot.tagged_notes.as_ref().map(|_| {
            let mut targets = targets.finish();
            if !targets.is_empty() {
                // Preserve the visible order and duplicate labels. Never fetch
                // a body for a suggestion or expose a hidden search snippet.
                let visible: HashMap<_, _> = snapshot
                    .notes
                    .iter()
                    .enumerate()
                    .map(|(rank, note)| {
                        ((note.notebook_id.as_str(), note.id.as_str()), (rank, note))
                    })
                    .collect();
                targets.sort_by_cached_key(|target| {
                    visible
                        .get(&(target.notebook_id.as_str(), target.id.as_str()))
                        .map_or(usize::MAX, |(rank, _)| *rank)
                });
                for target in &mut targets {
                    if let Some((_, note)) =
                        visible.get(&(target.notebook_id.as_str(), target.id.as_str()))
                    {
                        target.snippet = note
                            .snippet
                            .as_ref()
                            .map(|snippet| snippet.chars().take(MAX_SNIPPET_CHARS).collect());
                    }
                }
            }
            targets
        });
        Self {
            snapshot,
            link_targets,
        }
    }
}
