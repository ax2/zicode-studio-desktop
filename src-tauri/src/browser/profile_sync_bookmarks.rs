//! Canonical, selected bookmarks for the approved window's existing library.
use super::bookmarks::{self, Bookmark, Folder, Library};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

pub(super) const MAX_ITEMS: usize = 128;
const COLLISION: &str = "A selected bookmark already exists; review a different selection";
const INVALID: &str = "Invalid bookmark transfer";
const SELECT: &str =
    "Choose at least one bookmark or folder and at most 128 items including parent folders";

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Tree {
    pub(super) folders: Vec<Folder>,
    pub(super) bookmarks: Vec<Bookmark>,
}

impl Tree {
    pub(super) fn catalog(mut library: Library) -> Result<Self, String> {
        for bookmark in &mut library.bookmarks {
            sanitize(bookmark)?;
        }
        Ok(Self {
            folders: library.folders,
            bookmarks: library.bookmarks,
        })
    }

    pub(super) fn select(mut library: Library, ids: &[String]) -> Result<Self, String> {
        if ids.is_empty() || ids.len() > MAX_ITEMS {
            return Err(SELECT.into());
        }
        let parents: HashMap<_, _> = library
            .folders
            .iter()
            .map(|folder| (folder.id.as_str(), folder.parent_id.as_deref()))
            .chain(
                library
                    .bookmarks
                    .iter()
                    .map(|link| (link.id.as_str(), link.folder_id.as_deref())),
            )
            .collect();
        let mut explicit = HashSet::new();
        let mut included = HashSet::new();
        for id in ids {
            if !explicit.insert(id.as_str()) {
                return Err(INVALID.into());
            }
            let mut cursor = Some(id.as_str());
            while let Some(entry) = cursor {
                if !included.insert(entry) {
                    break;
                }
                if included.len() > MAX_ITEMS {
                    return Err(SELECT.into());
                }
                cursor = *parents.get(entry).ok_or(INVALID)?;
            }
        }
        let selected_ids: HashSet<_> = included.into_iter().map(str::to_owned).collect();
        let mut folders = Vec::new();
        let mut bookmarks = Vec::new();
        for folder in std::mem::take(&mut library.folders) {
            if selected_ids.contains(&folder.id) {
                folders.push(folder);
            }
        }
        for mut bookmark in library.bookmarks {
            if selected_ids.contains(&bookmark.id) {
                sanitize(&mut bookmark)?;
                bookmarks.push(bookmark);
            }
        }
        let mut selected = Library {
            revision: 0,
            folders,
            bookmarks,
        };
        let mut positions: Vec<_> = bookmarks::entries(&mut selected)
            .map(|(_, _, position)| position)
            .collect();
        positions.sort_by_key(|position| **position);
        for (index, position) in positions.into_iter().enumerate() {
            *position = Some(index as u32);
        }
        let tree = Self {
            folders: selected.folders,
            bookmarks: selected.bookmarks,
        };
        tree.validate()?;
        Ok(tree)
    }

    pub(super) fn validate(&self) -> Result<(), String> {
        let mut library = Library {
            revision: 0,
            folders: self.folders.clone(),
            bookmarks: self.bookmarks.clone(),
        };
        if self.folders.len() + self.bookmarks.len() > MAX_ITEMS {
            return Err(SELECT.into());
        }
        bookmarks::validate(&library)?;
        let entries = bookmarks::entries(&mut library);
        let mut ranks = Vec::new();
        for (id, _, position) in entries {
            if !Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
                return Err(INVALID.into());
            }
            ranks.push(position.ok_or(INVALID)?);
        }
        ranks.sort_unstable();
        if ranks.is_empty() || !(0..ranks.len() as u32).eq(ranks) {
            return Err(INVALID.into());
        }
        for link in &self.bookmarks {
            if link.shortcut || link.url.contains(['?', '#']) {
                return Err(INVALID.into());
            }
        }
        Ok(())
    }

    pub(super) fn into_library(self) -> Library {
        Library {
            revision: 0,
            folders: self.folders,
            bookmarks: self.bookmarks,
        }
    }

    pub(super) fn append(self, mut library: Library) -> Result<Library, String> {
        let offset = bookmarks::entries(&mut library)
            .filter_map(|(_, _, position)| *position)
            .max()
            .map_or(0, |rank| rank + 1);
        let mut existing = HashMap::new();
        for folder in &library.folders {
            let id = Uuid::parse_str(&folder.id).map_err(|_| INVALID)?;
            existing
                .entry(id)
                .and_modify(|entry| *entry = None)
                .or_insert(Some(folder));
        }
        for bookmark in &library.bookmarks {
            existing.insert(Uuid::parse_str(&bookmark.id).map_err(|_| INVALID)?, None);
        }

        let parent_ids: HashSet<_> = self
            .folders
            .iter()
            .filter_map(|folder| folder.parent_id.as_deref())
            .chain(
                self.bookmarks
                    .iter()
                    .filter_map(|bookmark| bookmark.folder_id.as_deref()),
            )
            .collect();
        let mut reused = HashSet::new();
        for folder in &self.folders {
            let id = Uuid::parse_str(&folder.id).map_err(|_| INVALID)?;
            if let Some(stored) = existing.get(&id) {
                // An exact ancestor only provides context. Its position stays local.
                if !parent_ids.contains(folder.id.as_str())
                    || !stored.is_some_and(|stored| {
                        stored.id == folder.id
                            && stored.title == folder.title
                            && stored.parent_id == folder.parent_id
                    })
                {
                    return Err(COLLISION.into());
                }
                reused.insert(folder.id.clone());
            }
        }

        let mut incoming = self.into_library();
        incoming
            .folders
            .retain(|folder| !reused.contains(&folder.id));
        for (id, _, position) in bookmarks::entries(&mut incoming) {
            if existing
                .insert(Uuid::parse_str(id).map_err(|_| INVALID)?, None)
                .is_some()
            {
                return Err(COLLISION.into());
            }
            *position = Some(position.ok_or(INVALID)? + offset);
        }
        library.folders.extend(incoming.folders);
        library.bookmarks.extend(incoming.bookmarks);
        Ok(library)
    }
}

fn sanitize(bookmark: &mut Bookmark) -> Result<(), String> {
    bookmarks::validate_url(&bookmark.url)?;
    if let Some(index) = bookmark.url.find(['?', '#']) {
        bookmark.url.truncate(index);
    }
    bookmark.shortcut = false;
    Ok(())
}
