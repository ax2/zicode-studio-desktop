//! Bounded local versions of explicitly selected entries. Never replay a network envelope.
use super::{
    check_fields, crypto, database_error, Change, Content, Endpoint, Field, Operation, Store, Tree,
};
use rusqlite::params;
use serde_json::{json, Value};
use uuid::Uuid;
use zeroize::Zeroizing;

impl Content {
    fn history_table(self) -> &'static str {
        match self {
            Self::Settings => "browser_sync_setting_history",
            Self::Bookmarks => "browser_sync_history",
        }
    }

    fn unavailable(self) -> &'static str {
        match self {
            Self::Settings => "This settings version is unavailable. Review another version.",
            Self::Bookmarks => "This bookmark version is unavailable. Review another version.",
        }
    }

    fn label(self, local: &Endpoint, id: Uuid) -> String {
        let scope = match self {
            Self::Settings => "settings",
            Self::Bookmarks => "bookmarks",
        };
        format!(
            "zicode.browser.{scope}.v1/{}/{}/{}",
            local.profile, local.generation, id
        )
    }
}

impl Store {
    pub(super) fn review_bookmark_tree(
        &self,
        owner: &str,
        peer: Endpoint,
        sequence: i64,
        tree: Tree,
        snapshot: Option<Uuid>,
        profile: Uuid,
    ) -> Result<(Operation, Value), String> {
        let current = self.read_sync_bookmarks(owner)?;
        let revision = current.revision;
        let mut exclusions = tree.selection_exclusions(&current)?;
        let changes = self.review_received_links(
            &profile.to_string(),
            &tree,
            &current,
            &mut exclusions,
            snapshot.is_some(),
        )?;
        let preview = json!({
            "kind": "receiveBookmarks", "tree": &tree, "selectionExclusions": exclusions,
            "linkChanges": &changes, "restoring": snapshot.is_some(),
        });
        Ok((
            Operation::BookmarkReceive {
                changes,
                peer,
                sequence,
                revision,
                tree,
                snapshot,
                keep_version: false,
            },
            preview,
        ))
    }

    pub(super) fn review_settings(
        &self,
        profile: Uuid,
        values: &Value,
        peer: Endpoint,
        sequence: i64,
        changes: Vec<Change>,
        snapshot: Option<Uuid>,
    ) -> Result<(Operation, Value), String> {
        check_fields(changes.iter().map(|change| change.field))?;
        let preview = self.preview_sync_patch(
            &profile.to_string(),
            changes
                .iter()
                .map(|change| (change.field.key(), change.value.clone())),
        )?;
        let fields = changes.iter().map(|change| change.field).collect();
        let rows: Vec<_> = changes.into_iter().map(|change| json!({
            "field": change.field, "current": &values[change.field.key()], "value": change.value,
        })).collect();
        Ok((
            Operation::Receive {
                peer,
                sequence,
                fields,
                preview,
                snapshot,
                keep_version: false,
            },
            json!({"kind":"receive", "changes":rows, "restoring":snapshot.is_some()}),
        ))
    }

    pub(super) fn bookmark_history(&self, profile: Uuid) -> Result<Vec<Value>, String> {
        self.version_list(profile, Content::Bookmarks)
    }

    pub(super) fn setting_history(&self, profile: Uuid) -> Result<Vec<Value>, String> {
        self.version_list(profile, Content::Settings)
    }

    fn version_list(&self, profile: Uuid, kind: Content) -> Result<Vec<Value>, String> {
        let table = kind.history_table();
        let mut query = self
            .0
            .prepare(&format!(
                "SELECT id,created,item_count FROM {table}
            WHERE profile=?1 ORDER BY rowid DESC LIMIT 10"
            ))
            .map_err(database_error)?;
        let rows=query.query_map([profile.to_string()], |row| Ok(json!({
            "id":row.get::<_,String>(0)?, "created":row.get::<_,i64>(1)?, "count":row.get::<_,i64>(2)?
        }))).map_err(database_error)?;
        rows.collect::<Result<_, _>>().map_err(database_error)
    }

    pub(super) fn save_setting_version(
        &self,
        local: &Endpoint,
        fields: &[Field],
    ) -> Result<(), String> {
        let values = self.sync_portable_values(&local.profile.to_string())?;
        let data: Vec<_> = fields
            .iter()
            .map(|&field| Change {
                field,
                value: values[field.key()].clone(),
            })
            .collect();
        self.save_version(local, Content::Settings, data.len(), &data)
    }

    pub(super) fn save_bookmark_version(
        &self,
        local: &Endpoint,
        owner: &str,
        ids: &[String],
    ) -> Result<(), String> {
        let tree = Tree::select(self.read_sync_bookmarks(owner)?, ids)?;
        self.save_version(
            local,
            Content::Bookmarks,
            tree.bookmarks.len() + tree.folders.len(),
            &tree,
        )
    }

    fn save_version(
        &self,
        local: &Endpoint,
        kind: Content,
        count: usize,
        value: &impl serde::Serialize,
    ) -> Result<(), String> {
        let table = kind.history_table();
        let data = Zeroizing::new(serde_json::to_vec(value).map_err(|_| kind.unavailable())?);
        if data.len() > kind.max_payload() {
            return Err(match kind {
                Content::Bookmarks => "Choose fewer bookmarks for this transfer",
                Content::Settings => kind.unavailable(),
            }
            .into());
        }
        let profile = local.profile.to_string();
        let id = Uuid::new_v4();
        let payload = crypto::protect(&data, kind.label(local, id).as_bytes(), true)
            .map_err(|_| kind.unavailable())?;
        self.0
            .execute(
                &format!(
                    "INSERT INTO {table}(profile,id,created,item_count,payload)
            VALUES(?1,?2,unixepoch(),?3,?4)"
                ),
                params![profile, id.to_string(), count, payload],
            )
            .map_err(database_error)?;
        self.0
            .execute(
                &format!(
                    "DELETE FROM {table} WHERE profile=?1 AND rowid NOT IN
            (SELECT rowid FROM {table} WHERE profile=?1 ORDER BY rowid DESC LIMIT 10)"
                ),
                [profile],
            )
            .map_err(database_error)?;
        Ok(())
    }

    pub(super) fn open_setting_version(
        &self,
        local: &Endpoint,
        id: Uuid,
    ) -> Result<Vec<Change>, String> {
        self.open_version(local, id, Content::Settings)
    }

    pub(super) fn open_bookmark_version(&self, local: &Endpoint, id: Uuid) -> Result<Tree, String> {
        let tree: Tree = self.open_version(local, id, Content::Bookmarks)?;
        tree.validate()?;
        Ok(tree)
    }

    fn open_version<T: serde::de::DeserializeOwned>(
        &self,
        local: &Endpoint,
        id: Uuid,
        kind: Content,
    ) -> Result<T, String> {
        let table = kind.history_table();
        let payload:Vec<u8>=self.0.query_row(&format!("SELECT payload FROM {table} WHERE profile=?1 AND id=?2 AND length(payload)<=?3"),
            params![local.profile.to_string(),id.to_string(),kind.max_payload()+4096],|row|row.get(0)).map_err(|_|kind.unavailable())?;
        let bytes = Zeroizing::new(
            crypto::protect(&payload, kind.label(local, id).as_bytes(), false)
                .map_err(|_| kind.unavailable())?,
        );
        serde_json::from_slice(&bytes).map_err(|_| kind.unavailable().into())
    }
}
