//! Bounded local versions of explicitly selected entries. Never replay a network envelope.
use super::{crypto, database_error, Content, Endpoint, Operation, Store, Tree};
use rusqlite::params;
use serde_json::{json, Value};
use uuid::Uuid;
use zeroize::Zeroizing;

const UNAVAILABLE: &str = "This bookmark version is unavailable. Review another version.";

fn label(local: &Endpoint, id: Uuid) -> String {
    format!(
        "zicode.browser.bookmarks.v1/{}/{}/{}",
        local.profile, local.generation, id
    )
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

    pub(super) fn bookmark_history(&self, profile: Uuid) -> Result<Vec<Value>, String> {
        let mut query = self
            .0
            .prepare(
                "SELECT id,created,item_count FROM browser_sync_history
            WHERE profile=?1 ORDER BY rowid DESC LIMIT 10",
            )
            .map_err(database_error)?;
        let rows = query.query_map([profile.to_string()], |row| Ok(json!({
            "id":row.get::<_,String>(0)?, "created":row.get::<_,i64>(1)?, "count":row.get::<_,i64>(2)?
        }))).map_err(database_error)?;
        rows.collect::<Result<_, _>>().map_err(database_error)
    }

    pub(super) fn save_bookmark_version(
        &self,
        local: &Endpoint,
        owner: &str,
        ids: &[String],
    ) -> Result<(), String> {
        let tree = Tree::select(self.read_sync_bookmarks(owner)?, ids)?;
        let data = Zeroizing::new(serde_json::to_vec(&tree).map_err(|_| UNAVAILABLE)?);
        if data.len() > Content::Bookmarks.max_payload() {
            return Err("Choose fewer bookmarks for this transfer".into());
        }
        let profile = local.profile.to_string();
        let id = Uuid::new_v4();
        let payload =
            crypto::protect(&data, label(local, id).as_bytes(), true).map_err(|_| UNAVAILABLE)?;
        self.0
            .execute(
                "INSERT INTO browser_sync_history(profile,id,created,item_count,payload)
            VALUES(?1,?2,unixepoch(),?3,?4)",
                params![
                    profile,
                    id.to_string(),
                    tree.bookmarks.len() + tree.folders.len(),
                    payload
                ],
            )
            .map_err(database_error)?;
        self.0
            .execute(
                "DELETE FROM browser_sync_history WHERE profile=?1 AND rowid NOT IN
            (SELECT rowid FROM browser_sync_history WHERE profile=?1 ORDER BY rowid DESC LIMIT 10)",
                [profile],
            )
            .map_err(database_error)?;
        Ok(())
    }

    pub(super) fn open_bookmark_version(&self, local: &Endpoint, id: Uuid) -> Result<Tree, String> {
        let payload:Vec<u8> = self.0.query_row("SELECT payload FROM browser_sync_history WHERE profile=?1 AND id=?2 AND length(payload)<=?3",
            params![local.profile.to_string(),id.to_string(),Content::Bookmarks.max_payload()+4096], |row|row.get(0)).map_err(|_|UNAVAILABLE)?;
        let bytes = Zeroizing::new(
            crypto::protect(&payload, label(local, id).as_bytes(), false)
                .map_err(|_| UNAVAILABLE)?,
        );
        let tree: Tree = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
        tree.validate()?;
        Ok(tree)
    }
}
