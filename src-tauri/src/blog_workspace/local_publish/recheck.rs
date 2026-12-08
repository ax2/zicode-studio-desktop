use super::{directory_id, hold_child_directories, measure, open_regular, single_link};
use super::{
    is_local_drive, presented, publish_history, site, Manifest, MAX_ENTRIES, MAX_OUTPUT_BYTES,
};
use crate::windows_directory::{self, DirectoryId};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io,
    path::{Path, PathBuf},
};

#[derive(Serialize, Deserialize)]
pub(in crate::blog_workspace) struct Baseline {
    pub(super) destination: PathBuf,
    pub(super) parent: DirectoryId,
    pub(super) target: DirectoryId,
    pub(super) manifest: Manifest,
}

impl Baseline {
    pub(in crate::blog_workspace) fn matches_receipt(
        &self,
        destination: &str,
        digest: &str,
        files: u32,
    ) -> bool {
        presented(&self.destination) == Path::new(destination)
            && self.manifest.check_limits().is_ok()
            && self.manifest.files.len() == files as usize
            && self.manifest.digest() == digest
    }

    fn inspect(&self, root: &Path, picked: Option<&Path>) -> Option<Report> {
        let parent = self.destination.parent()?;
        let _parent_handles = hold_original_parent(root, parent, &self.parent)?;
        let destination = match picked {
            Some(picked) if picked.parent()? == presented(parent) => {
                parent.join(picked.file_name()?)
            }
            Some(_) => return Some(Report::OutsideAuthorizedFolder),
            None => self.destination.clone(),
        };
        let _target = open_original_target(&destination, &self.target)?;
        let mut scan = Scan::default();
        scan.walk(&destination, &self.manifest).ok()?;
        Some(Report::Compared {
            destination: presented(&destination),
            complete: scan.complete,
            changes: scan.changes,
        })
    }
}

pub(super) fn hold_original_parent(
    root: &Path,
    path: &Path,
    expected: &DirectoryId,
) -> Option<Vec<File>> {
    if !is_local_drive(path) || path.starts_with(root) {
        return None;
    }
    let handles = windows_directory::hold_exact(path).ok()?;
    (&directory_id(&handles).ok()? == expected).then_some(handles)
}

pub(super) fn open_original_target(path: &Path, expected: &DirectoryId) -> Option<File> {
    let handle = windows_directory::open(path, false).ok()?;
    (&windows_directory::identity(&handle).ok()? == expected).then_some(handle)
}

pub(super) fn matches_pinned(path: &Path, manifest: &Manifest) -> bool {
    let mut scan = Scan::default();
    scan.walk(path, manifest).is_ok() && scan.complete && scan.changes.is_empty()
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(in crate::blog_workspace) enum Report {
    BaselineUnavailable,
    TargetUnavailable,
    OutsideAuthorizedFolder,
    Compared {
        destination: PathBuf,
        complete: bool,
        changes: BTreeMap<String, Change>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::blog_workspace) enum Change {
    Missing,
    Changed,
    Added,
    Unreadable,
}

pub(in crate::blog_workspace) fn review(
    profile: &Path,
    root: &Path,
    publication_id: i64,
    picked: Option<&Path>,
) -> Result<Report, &'static str> {
    let Some(baseline) = publish_history::baseline(profile, root, publication_id)? else {
        return Ok(Report::BaselineUnavailable);
    };
    Ok(baseline
        .inspect(root, picked)
        .unwrap_or(Report::TargetUnavailable))
}

#[derive(Default)]
struct Scan {
    changes: BTreeMap<String, Change>,
    visited: BTreeSet<String>,
    blocked: BTreeSet<String>,
    entries: usize,
    bytes: u64,
    complete: bool,
}

impl Scan {
    fn walk(&mut self, root: &Path, expected: &Manifest) -> io::Result<()> {
        self.complete = true;
        let mut dirs = vec![(root.to_owned(), String::new())];
        'scan: while let Some((directory, name)) = dirs.pop() {
            let entries = hold_child_directories(root, &directory, false)
                .and_then(|held| Ok((held, directory.read_dir()?)));
            let (_held, entries) = match entries {
                Ok(entries) => entries,
                Err(error) if directory == root => return Err(error),
                Err(_) => {
                    self.unreadable(name);
                    continue;
                }
            };
            for entry in entries {
                self.entries += 1;
                if self.entries > MAX_ENTRIES {
                    self.complete = false;
                    break 'scan;
                }
                let Ok(entry) = entry else {
                    self.complete = false;
                    continue;
                };
                let filename = entry.file_name();
                let Some(filename) = filename
                    .to_str()
                    .filter(|name| !name.chars().any(char::is_control))
                else {
                    self.complete = false;
                    continue;
                };
                let relative = if name.is_empty() {
                    filename.to_owned()
                } else {
                    format!("{name}/{filename}")
                };
                self.visited.insert(relative.clone());
                let path = entry.path();
                match path.symlink_metadata() {
                    Ok(metadata)
                        if !site::linked(&metadata) && !filename.eq_ignore_ascii_case(".git") =>
                    {
                        if metadata.is_dir() {
                            if expected.files.contains_key(&relative) {
                                self.changes.insert(relative.clone(), Change::Changed);
                            }
                            dirs.push((path, relative));
                        } else {
                            self.file(&path, relative, expected);
                        }
                    }
                    _ => self.unreadable(relative),
                }
            }
        }
        if self.complete {
            for name in expected.names() {
                if !self.visited.contains(name)
                    && !name
                        .match_indices('/')
                        .any(|(i, _)| self.blocked.contains(&name[..i]))
                {
                    self.changes.insert(name.clone(), Change::Missing);
                }
            }
        }
        // An unreadable subtree has an explicit path, so missing siblings can
        // still be reported while the overall result remains incomplete.
        self.complete &= self.blocked.is_empty();
        Ok(())
    }

    fn unreadable(&mut self, name: String) {
        self.blocked.insert(name.clone());
        self.changes.insert(name, Change::Unreadable);
    }

    fn file(&mut self, path: &Path, name: String, expected: &Manifest) {
        let proof = expected.files.get(&name);
        let result: io::Result<Option<Change>> = (|| {
            let file = open_regular(path)?;
            if !single_link(&file) {
                return Err(io::Error::other("not a standalone file"));
            }
            let Some(proof) = proof else {
                return Ok(Some(Change::Added));
            };
            let size = file.metadata()?.len();
            if size != proof.0 {
                return Ok(Some(Change::Changed));
            }
            if size > MAX_OUTPUT_BYTES - self.bytes {
                return Err(io::Error::other("review size limit exceeded"));
            }
            self.bytes += size;
            let actual = measure(file, io::sink(), size)?;
            Ok((&actual != proof).then_some(Change::Changed))
        })();
        match result {
            Err(_) => self.unreadable(name),
            Ok(Some(change)) => {
                self.changes.insert(name, change);
            }
            Ok(None) => {}
        }
    }
}
