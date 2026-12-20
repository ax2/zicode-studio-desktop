//! Compare only the remote fields previously accepted by this paired profile.
use super::super::Store;
use super::{Bookmark, ExclusionReason, Library, SelectionExclusion, Tree, INVALID};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

pub(in super::super) type LinkChanges = BTreeMap<String, LinkChange>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Choice {
    Local,
    Incoming,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LinkChoices {
    title: Option<Choice>,
    url: Option<Choice>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(in super::super) enum LinkChange {
    Restore,
    Update {
        #[serde(rename = "titleConflict")]
        title_conflict: bool,
        #[serde(rename = "urlConflict")]
        url_conflict: bool,
        title: Option<String>,
        url: Option<String>,
        #[serde(rename = "previousTitle")]
        previous_title: Option<String>,
        #[serde(rename = "previousUrl")]
        previous_url: Option<String>,
    },
}

impl LinkChange {
    pub(in super::super) fn resolve(&mut self, choices: Option<LinkChoices>) -> bool {
        let Self::Update {
            title_conflict,
            url_conflict,
            title,
            url,
            ..
        } = self
        else {
            return choices.is_none();
        };
        let Some(choices) = choices else {
            return !*title_conflict && !*url_conflict;
        };
        if !*title_conflict && !*url_conflict
            || *title_conflict != choices.title.is_some()
            || *url_conflict != choices.url.is_some()
        {
            return false;
        }
        if matches!(choices.title, Some(Choice::Local)) {
            *title = None;
        }
        if matches!(choices.url, Some(Choice::Local)) {
            *url = None;
        }
        true
    }

    pub(super) fn is_update(&self) -> bool {
        matches!(self, Self::Update { .. })
    }

    pub(super) fn apply(&self, local: &mut Bookmark) -> Result<(), String> {
        let Self::Update { title, url, .. } = self else {
            return Err(INVALID.into());
        };
        if let Some(value) = title {
            local.title.clone_from(value);
        }
        if let Some(value) = url {
            local.url.clone_from(value);
        }
        Ok(())
    }
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

// Return the proposed remote edit and whether it needs an explicit decision.
fn change(base: &[u8; 32], local: &str, remote: &str) -> (Option<String>, bool) {
    if local == remote || digest(remote) == *base {
        (None, false)
    } else {
        (Some(remote.to_owned()), digest(local) != *base)
    }
}

impl Store {
    pub(in super::super) fn remember_received_links(
        &self,
        profile: &str,
        tree: &Tree,
    ) -> Result<(), String> {
        let mut write = self
            .0
            .prepare(
                "INSERT OR REPLACE INTO browser_sync_received_links
             (profile, entry, parent, title_digest, url_digest) VALUES (?1, ?2, ?3, ?4, ?5)",
            )
            .map_err(|_| INVALID)?;
        for link in &tree.bookmarks {
            write
                .execute(params![
                    profile,
                    link.id,
                    link.folder_id,
                    digest(&link.title),
                    digest(&link.url)
                ])
                .map_err(|_| INVALID)?;
        }
        Ok(())
    }

    pub(in super::super) fn review_received_links<'a>(
        &self,
        profile: &str,
        tree: &'a Tree,
        current: &Library,
        exclusions: &mut Vec<SelectionExclusion<'a>>,
    ) -> Result<LinkChanges, String> {
        let mut read = self
            .0
            .prepare(
                "SELECT parent, title_digest, url_digest FROM browser_sync_received_links
             WHERE profile=?1 AND entry=?2",
            )
            .map_err(|_| INVALID)?;
        let local: HashMap<_, _> = current.bookmarks.iter().map(|b| (&b.id, b)).collect();
        let mut changes = LinkChanges::new();
        for incoming in &tree.bookmarks {
            let Some((parent, title_base, url_base)) = read
                .query_row(params![profile, incoming.id], |row| {
                    Ok((
                        row.get::<_, Option<String>>(0)?,
                        row.get::<_, [u8; 32]>(1)?,
                        row.get::<_, [u8; 32]>(2)?,
                    ))
                })
                .optional()
                .map_err(|_| INVALID)?
            else {
                continue;
            };
            let Some(exclusion) = exclusions.iter_mut().find(|item| item.id == incoming.id) else {
                changes.insert(incoming.id.clone(), LinkChange::Restore);
                continue;
            };
            if !matches!(exclusion.reason, ExclusionReason::ExistingBookmark) {
                continue;
            }
            let Some(stored) = local.get(&incoming.id) else {
                continue;
            };
            // A move made only here is independent of remote content edits.
            // The selected tree also carries its ancestors. Never recreate a
            // deleted parent merely to update a link that has moved away.
            if incoming.folder_id != stored.folder_id
                && (incoming.folder_id != parent
                    || parent
                        .as_ref()
                        .is_some_and(|id| !current.folders.iter().any(|folder| folder.id == *id)))
            {
                exclusion.reason = ExclusionReason::IncompatibleFolder;
                continue;
            }
            let (title, title_conflict) = change(&title_base, &stored.title, &incoming.title);
            let (url, url_conflict) = change(&url_base, &stored.url, &incoming.url);
            // Query and fragment data must stay out of the review and cannot
            // be replaced as a side effect of merging another field.
            if url.is_some() && stored.url.contains(['?', '#']) {
                exclusion.reason = ExclusionReason::ChangedOnBothDevices;
                continue;
            }
            if title.is_some() || url.is_some() {
                changes.insert(
                    incoming.id.clone(),
                    LinkChange::Update {
                        title_conflict,
                        url_conflict,
                        previous_title: title.as_ref().map(|_| stored.title.clone()),
                        previous_url: url.as_ref().map(|_| stored.url.clone()),
                        title,
                        url,
                    },
                );
            }
        }
        exclusions.retain(|item| !changes.contains_key(item.id));
        Ok(changes)
    }
}
