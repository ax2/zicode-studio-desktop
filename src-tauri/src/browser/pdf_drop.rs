//! Keep Explorer paths inside the source PDF view. Only one-shot IDs and names reach Studio.
use std::{
    cell::RefCell,
    collections::HashMap,
    path::PathBuf,
    time::{Duration, Instant},
};

const TTL: Duration = Duration::from_secs(120);
pub(super) const MAX_PENDING: usize = 256;

pub(crate) fn limit(path: &std::path::Path) -> Option<usize> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "pdf" => Some(64 * 1024 * 1024),
        "txt" | "md" | "markdown" | "html" | "htm" => Some(1024 * 1024),
        _ => None,
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub(crate) struct Ticket {
    id: String,
    name: String,
}

#[derive(Default)]
pub(super) struct Pending(RefCell<HashMap<String, (Instant, PathBuf)>>);

impl Pending {
    pub fn insert(&self, paths: Vec<PathBuf>) -> (Vec<Ticket>, usize) {
        let mut pending = self.0.borrow_mut();
        pending.retain(|_, (time, _)| time.elapsed() < TTL);
        let mut files = vec![];
        let count = paths.len();
        for path in paths {
            if pending.len() >= MAX_PENDING || files.len() >= MAX_PENDING {
                break;
            }
            let Some(name) = path.file_name().and_then(|v| v.to_str()).map(str::to_owned) else {
                continue;
            };
            let id = uuid::Uuid::new_v4().to_string();
            // Unknown names are returned for feedback only and never grant a read.
            if limit(&path).is_some() {
                pending.insert(id.clone(), (Instant::now(), path));
            }
            files.push(Ticket { id, name });
        }
        let unreadable = count - files.len();
        (files, unreadable)
    }

    pub fn take(&self, id: &str) -> Option<PathBuf> {
        let (time, path) = self.0.borrow_mut().remove(id)?;
        (time.elapsed() < TTL).then_some(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsupported_names_do_not_consume_read_slots() {
        let pending = Pending::default();
        let (items, _) = pending.insert(vec!["folder".into(), "unknown.sample".into()]);
        assert_eq!(items.len(), 2);
        assert!(items.iter().all(|item| pending.take(&item.id).is_none()));
        let (items, skipped) = pending.insert(vec!["a.PDF".into(); MAX_PENDING + 1]);
        assert_eq!((items.len(), skipped), (MAX_PENDING, 1));
    }

    #[test]
    fn repeated_drops_are_ordered_private_and_scoped_to_the_source_view() {
        let pending = Pending::default();
        let path = PathBuf::from("private/旅行 笔记.md");
        let (first, _) = pending.insert(vec![path.clone()]);
        let (next, skipped) = pending.insert(vec![path.clone(), "private/b.txt".into()]);
        assert_eq!(skipped, 0);
        assert_eq!(next[0].name, "旅行 笔记.md");
        assert_eq!(next[1].name, "b.txt");
        assert!(!serde_json::to_string(&next).unwrap().contains("private"));
        assert_eq!(Pending::default().take(&first[0].id), None);
        assert_eq!(pending.take(&first[0].id), Some(path.clone()));
        assert_eq!(pending.take(&first[0].id), None);
        assert_eq!(pending.take(&next[0].id), Some(path));
        pending.0.borrow_mut().get_mut(&next[1].id).unwrap().0 -= TTL;
        assert_eq!(pending.take(&next[1].id), None);
    }
}
