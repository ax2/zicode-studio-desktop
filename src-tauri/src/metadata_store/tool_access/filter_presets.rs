use super::{valid_id, MetadataStore, MAX_SAFE_REVISION};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

const MAX_ITEMS: usize = 40;
const MAX_BYTES: usize = 32 * 1024;
const INVALID: &str = "tool_filter_presets_invalid";
const UNAVAILABLE: &str = "tool_filter_presets_unavailable";
const CHANGED: &str = "tool_filter_presets_changed";

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct FilterPreset {
    name: String,
    source: String,
    category: String,
    availability: String,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum FilterRequest {
    Read {
        #[serde(default)]
        legacy: Vec<FilterPreset>,
    },
    Write {
        revision: u64,
        items: Vec<FilterPreset>,
    },
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Snapshot {
    revision: u64,
    items: Vec<FilterPreset>,
}

fn valid_items(items: &[FilterPreset]) -> bool {
    let identifier = |s: &str, max: usize| {
        s.len() <= max
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
    };
    let mut names = std::collections::HashSet::new();
    items.len() <= MAX_ITEMS
        && items.iter().all(|p| {
            !p.name.is_empty()
                && p.name.trim() == p.name
                && p.name.encode_utf16().count() <= 48
                && !p
                    .name
                    .chars()
                    .any(|c| c.is_control() || matches!(c, '/' | '\\'))
                && names.insert(&p.name)
                && (matches!(p.source.as_str(), "@builtin" | "@external")
                    || identifier(&p.source, 256))
                && identifier(&p.category, 64)
                && matches!(
                    p.availability.as_str(),
                    "" | "available" | "disabled" | "needsPermission"
                )
                && !(p.source.is_empty() && p.category.is_empty() && p.availability.is_empty())
        })
}

impl MetadataStore {
    pub(crate) fn tool_filter_presets(
        &mut self,
        scene: &str,
        workspace: &str,
        request: FilterRequest,
    ) -> Result<Snapshot, &'static str> {
        if !valid_id(scene) || !valid_id(workspace) {
            return Err(INVALID);
        }
        let scope = serde_json::to_string(&(scene, workspace)).map_err(|_| INVALID)?;
        let key = format!("tool-filter-presets.v1:{scope}");
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| UNAVAILABLE)?;
        let stored: Option<Option<String>> = tx.query_row(
            "SELECT CASE WHEN length(CAST(value_json AS BLOB)) <= ?2 THEN value_json ELSE NULL END FROM preferences WHERE key = ?1",
            params![key, MAX_BYTES],
            |row| row.get(0),
        ).optional().map_err(|_| UNAVAILABLE)?;
        let snapshot: Snapshot = match stored {
            None => Snapshot::default(),
            Some(Some(raw)) => serde_json::from_str(&raw).map_err(|_| INVALID)?,
            Some(None) => return Err(INVALID),
        };
        if !valid_items(&snapshot.items) || snapshot.revision > MAX_SAFE_REVISION {
            return Err(INVALID);
        }
        let items = match request {
            FilterRequest::Read { legacy } => {
                if snapshot.revision != 0 || legacy.is_empty() {
                    return Ok(snapshot);
                }
                legacy
            }
            FilterRequest::Write { revision, items } if revision == snapshot.revision => items,
            FilterRequest::Write { .. } => return Err(CHANGED),
        };
        if !valid_items(&items) || snapshot.revision == MAX_SAFE_REVISION {
            return Err(INVALID);
        }
        let next = Snapshot {
            revision: snapshot.revision + 1,
            items,
        };
        let raw = serde_json::to_string(&next).map_err(|_| INVALID)?;
        tx.execute(
            "INSERT INTO preferences(key, value_json) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json",
            params![key, raw],
        ).map_err(|_| UNAVAILABLE)?;
        tx.commit().map_err(|_| UNAVAILABLE)?;
        Ok(next)
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::fixture;
    use super::*;

    fn legacy(name: &str) -> FilterRequest {
        serde_json::from_value(serde_json::json!({"kind":"read","legacy":[{
            "name":name,"source":"test.plugin","category":"text","availability":"available"
        }]}))
        .unwrap()
    }

    #[test]
    fn reloads_durable_scope_and_does_not_reimport_deleted_legacy_records() {
        let dir = fixture();
        let path = dir.join("metadata.sqlite3");
        let mut store = MetadataStore::open(&path).unwrap();
        let first = store
            .tool_filter_presets("scene", "workspace", legacy("文本"))
            .unwrap();
        assert_eq!((first.revision, first.items[0].name.as_str()), (1, "文本"));
        let mut other = MetadataStore::open(&path).unwrap();
        assert_eq!(
            other
                .tool_filter_presets("scene", "workspace", legacy("stale"))
                .unwrap()
                .items[0]
                .name,
            "文本"
        );
        assert!(matches!(
            other.tool_filter_presets(
                "scene",
                "workspace",
                FilterRequest::Write {
                    revision: 0,
                    items: vec![]
                }
            ),
            Err(CHANGED)
        ));
        other
            .tool_filter_presets(
                "scene",
                "workspace",
                FilterRequest::Write {
                    revision: 1,
                    items: vec![],
                },
            )
            .unwrap();
        assert!(store
            .tool_filter_presets("scene", "workspace", legacy("文本"))
            .unwrap()
            .items
            .is_empty());
        for (scene, workspace) in [("another", "workspace"), ("scene", "another")] {
            assert_eq!(
                store
                    .tool_filter_presets(scene, workspace, FilterRequest::Read { legacy: vec![] })
                    .unwrap()
                    .revision,
                0
            );
        }
        drop(other);
        drop(store);
        let mut reopened = MetadataStore::open(&path).unwrap();
        let snapshot = reopened
            .tool_filter_presets("scene", "workspace", legacy("文本"))
            .unwrap();
        assert_eq!(snapshot.revision, 2);
        assert!(snapshot.items.is_empty());
        drop(reopened);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_unknown_fields_and_invalid_filter_data() {
        assert!(serde_json::from_value::<FilterRequest>(serde_json::json!({
            "kind":"write","revision":0,"items":[{
                "name":"x","source":"x","category":"","availability":"","query":"private"
            }]
        }))
        .is_err());
        let dir = fixture();
        let mut store = MetadataStore::open(&dir.join("metadata.sqlite3")).unwrap();
        assert!(matches!(
            store.tool_filter_presets("scene", "workspace", legacy("invalid/name")),
            Err(INVALID)
        ));
        drop(store);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
