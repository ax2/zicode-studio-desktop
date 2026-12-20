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
    destination: Option<Choice>,
}

#[derive(Serialize)]
pub(in super::super) struct Destination {
    previous: Vec<String>,
    incoming: Vec<String>,
    #[serde(skip)]
    target: Option<String>,
}

// Only paths from the validated receiving library may become move targets.
fn path<'a>(
    folders: &HashMap<&str, &'a super::Folder>,
    mut id: Option<&'a str>,
) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    while let Some(key) = id {
        let folder = folders.get(key).ok_or(INVALID)?;
        names.push(folder.title.clone());
        id = folder.parent_id.as_deref();
    }
    names.reverse();
    Ok(names)
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(in super::super) enum LinkChange {
    Restore,
    FolderTitle {
        #[serde(rename = "previousTitle")]
        previous_title: String,
        title: String,
        #[serde(skip)]
        approved: bool,
    },
    Update {
        #[serde(skip_serializing_if = "Option::is_none")]
        destination: Option<Box<Destination>>,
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
        if let Self::FolderTitle {
            approved,
            title,
            previous_title,
        } = self
        {
            let Some(LinkChoices {
                title: Some(choice),
                url: None,
                destination: None,
            }) = choices
            else {
                return false;
            };
            if matches!(choice, Choice::Local) {
                title.clone_from(previous_title);
            }
            *approved = true;
            return true;
        }
        let Self::Update {
            destination,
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
            return destination.is_none() && !*title_conflict && !*url_conflict;
        };
        if destination.is_none() && !*title_conflict && !*url_conflict
            || destination.is_some() != choices.destination.is_some()
            || *title_conflict != choices.title.is_some()
            || *url_conflict != choices.url.is_some()
        {
            return false;
        }
        if matches!(choices.destination, Some(Choice::Local)) {
            *destination = None;
        }
        if matches!(choices.title, Some(Choice::Local)) {
            *title = None;
        }
        if matches!(choices.url, Some(Choice::Local)) {
            *url = None;
        }
        true
    }

    pub(super) fn folder_title(&self) -> Option<&str> {
        match self {
            Self::FolderTitle {
                approved: true,
                title,
                ..
            } => Some(title),
            _ => None,
        }
    }

    pub(super) fn is_update(&self) -> bool {
        matches!(self, Self::Update { .. })
    }

    pub(super) fn apply(&self, local: &mut Bookmark) -> Result<(), String> {
        let Self::Update {
            title,
            url,
            destination,
            ..
        } = self
        else {
            return Err(INVALID.into());
        };
        if let Some(change) = destination {
            local.folder_id.clone_from(&change.target);
        }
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
        current: &Library,
    ) -> Result<(), String> {
        // Matching local ancestors are context, not proof of a previously imported folder.
        for folder in &tree.folders {
            if !current.folders.iter().any(|local| local.id == folder.id) {
                self.0.execute(
                    "INSERT OR REPLACE INTO browser_sync_received_folders (profile, entry, parent) VALUES (?1, ?2, ?3)",
                    params![profile, folder.id, folder.parent_id],
                ).map_err(|_| INVALID)?;
            }
        }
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
        restoring: bool,
    ) -> Result<LinkChanges, String> {
        let mut read = self
            .0
            .prepare(
                "SELECT parent, title_digest, url_digest FROM browser_sync_received_links
             WHERE profile=?1 AND entry=?2",
            )
            .map_err(|_| INVALID)?;
        let local: HashMap<_, _> = current.bookmarks.iter().map(|b| (&b.id, b)).collect();
        let folders: HashMap<_, _> = current.folders.iter().map(|f| (f.id.as_str(), f)).collect();
        let mut changes = LinkChanges::new();
        for incoming in &tree.folders {
            let Some(stored) = folders.get(incoming.id.as_str()) else {
                continue;
            };
            if stored.parent_id != incoming.parent_id || stored.title == incoming.title {
                continue;
            }
            if incoming.parent_id.as_ref().is_some_and(|parent| {
                !exclusions.iter().any(|item| {
                    item.id == parent && matches!(item.reason, ExclusionReason::ExistingParent)
                })
            }) {
                continue;
            }
            let known: bool = self.0.query_row(
                "SELECT EXISTS(SELECT 1 FROM browser_sync_received_folders WHERE profile=?1 AND entry=?2 AND parent IS ?3)",
                params![profile, incoming.id, incoming.parent_id], |row| row.get(0)
            ).map_err(|_| INVALID)?;
            if known {
                changes.insert(
                    incoming.id.clone(),
                    LinkChange::FolderTitle {
                        previous_title: stored.title.clone(),
                        title: incoming.title.clone(),
                        approved: false,
                    },
                );
            }
        }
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
            // Selecting a link includes its ancestors. Avoid adding a folder
            // when the user only wanted to keep the current destination.
            if incoming
                .folder_id
                .as_deref()
                .is_some_and(|id| !folders.contains_key(id))
            {
                exclusion.reason = ExclusionReason::IncompatibleFolder;
                continue;
            }
            let destination = if incoming.folder_id != stored.folder_id
                && (restoring || incoming.folder_id != parent)
            {
                Some(Box::new(Destination {
                    previous: path(&folders, stored.folder_id.as_deref())?,
                    incoming: path(&folders, incoming.folder_id.as_deref())?,
                    target: incoming.folder_id.clone(),
                }))
            } else {
                None
            };
            let compare = |base: &[u8; 32], local: &str, remote: &str| {
                if restoring && local != remote {
                    (Some(remote.to_owned()), true)
                } else {
                    change(base, local, remote)
                }
            };
            let (title, title_conflict) = compare(&title_base, &stored.title, &incoming.title);
            let (url, url_conflict) = compare(&url_base, &stored.url, &incoming.url);
            // Query and fragment data must stay out of the review and cannot
            // be replaced as a side effect of merging another field.
            if url.is_some() && stored.url.contains(['?', '#']) {
                exclusion.reason = ExclusionReason::ChangedOnBothDevices;
                continue;
            }
            if title.is_some() || url.is_some() || destination.is_some() {
                changes.insert(
                    incoming.id.clone(),
                    LinkChange::Update {
                        destination,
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
