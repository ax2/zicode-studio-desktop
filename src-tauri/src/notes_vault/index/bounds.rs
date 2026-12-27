//! Directory and response limits are independent of the visible page size.

/// Process at most `limit` entries, then probe once without opening another file.
/// A partial scan still supplies the ordinary page, never a unique title match.
pub(super) fn scan_complete<T, E>(
    mut entries: impl Iterator<Item = Result<T, E>>,
    limit: usize,
    mut visit: impl FnMut(T) -> bool,
) -> bool {
    let mut complete = true;
    for entry in entries.by_ref().take(limit) {
        if !entry.is_ok_and(&mut visit) {
            complete = false;
        }
    }
    complete && entries.next().is_none()
}

/// Keep only whole indexes. An empty array disables the client's legacy
/// first-page fallback, which could otherwise silently resolve the wrong note.
pub(super) struct CompleteIndex<T> {
    entries: Option<Vec<T>>,
    limit: usize,
}

impl<T> CompleteIndex<T> {
    pub(super) fn new(enabled: bool, limit: usize) -> Self {
        Self {
            entries: enabled.then(Vec::new),
            limit,
        }
    }

    pub(super) fn invalidate(&mut self) {
        self.entries = None;
    }

    pub(super) fn push(&mut self, build: impl FnOnce() -> Option<T>) {
        let Some(entries) = &mut self.entries else {
            return;
        };
        if entries.len() < self.limit {
            if let Some(entry) = build() {
                entries.push(entry);
                return;
            }
        }
        self.invalidate();
    }

    pub(super) fn finish(self) -> Vec<T> {
        self.entries.unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_exact_overflow_entry_from_truncation_without_opening_more_files() {
        let limit = 2_001;
        for count in [0, 2_000, 2_001, 2_002, 100_000] {
            let mut scanned = 0;
            let mut reads = 0;
            let entries = (0..count).map(Ok::<_, ()>).inspect(|_| scanned += 1);
            let complete = scan_complete(entries, limit, |_| {
                reads += 1;
                true
            });
            assert_eq!(complete, count <= limit);
            assert_eq!(scanned, count.min(limit + 1));
            assert_eq!(reads, count.min(limit));
        }
    }

    #[test]
    fn enumeration_and_read_errors_keep_other_rows_but_invalidate_uniqueness() {
        for entries in [[Err(()), Ok(2)], [Ok(1), Ok(2)]] {
            let mut rows = Vec::new();
            assert!(!scan_complete(entries.into_iter(), 2, |id| {
                rows.push(id);
                id != 1
            }));
            assert_eq!(rows.last(), Some(&2));
        }
    }

    #[test]
    fn rejects_partial_indexes_without_allocating_more_targets() {
        let mut exact = CompleteIndex::new(true, 2);
        exact.push(|| Some("same"));
        exact.push(|| Some("same"));
        assert_eq!(exact.finish(), ["same", "same"]);

        let mut full = CompleteIndex::new(true, 1);
        full.push(|| Some("first"));
        full.push(|| panic!("do not copy an over-budget target"));
        assert!(full.finish().is_empty());

        let mut invalid = CompleteIndex::new(true, 2);
        invalid.push(|| Some("first"));
        invalid.push(|| None);
        invalid.push(|| panic!("do not rebuild a partial index"));
        assert!(invalid.finish().is_empty());

        let mut disabled = CompleteIndex::<()>::new(false, 1);
        disabled.push(|| panic!("no index requested"));
        assert!(disabled.finish().is_empty());
    }
}
