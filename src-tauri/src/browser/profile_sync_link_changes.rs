//! Compare only the remote fields previously accepted by this paired profile.
use super::super::Store;
use super::{Bookmark, ExclusionReason, Library, SelectionExclusion, Tree, INVALID};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

pub(in super::super) type LinkChanges = BTreeMap<String, LinkChange>;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(in super::super) enum LinkChange {
    Restore,
    Update {
        title: Option<String>,
        url: Option<String>,
        #[serde(rename = "previousTitle")]
        previous_title: Option<String>,
        #[serde(rename = "previousUrl")]
        previous_url: Option<String>,
    },
}

impl LinkChange {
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

// A local edit survives an unchanged remote value. Never replace two divergent edits.
fn change(base: &[u8; 32], local: &str, remote: &str) -> Result<Option<String>, ()> {
    if local == remote || digest(remote) == *base {
        Ok(None)
    } else if digest(local) == *base {
        Ok(Some(remote.to_owned()))
    } else {
        Err(())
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
            if stored.folder_id != parent || incoming.folder_id != parent {
                exclusion.reason = ExclusionReason::IncompatibleFolder;
                continue;
            }
            let (Ok(title), Ok(url)) = (
                change(&title_base, &stored.title, &incoming.title),
                change(&url_base, &stored.url, &incoming.url),
            ) else {
                exclusion.reason = ExclusionReason::ChangedOnBothDevices;
                continue;
            };
            if title.is_some() || url.is_some() {
                changes.insert(
                    incoming.id.clone(),
                    LinkChange::Update {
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
