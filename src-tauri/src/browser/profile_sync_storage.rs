//! Persist pairing scope and commit the reviewed handoff on the existing transaction.
use super::{
    bookmarks, crypto, database_error, Binding, Content, Endpoint, Keys, Operation, Pair, Store,
    STALE, WRONG_LIBRARY,
};
use rusqlite::params;
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;

impl Store {
    pub(super) fn prepare_sync_storage(&self) -> Result<(), String> {
        self.0
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS browser_sync_device (
                id INTEGER PRIMARY KEY CHECK(id = 1), signing BLOB NOT NULL, exchange BLOB NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_sync_bindings (
                profile TEXT PRIMARY KEY, generation TEXT NOT NULL, peer TEXT,
                sent INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS browser_sync_bookmark_scopes (
                profile TEXT PRIMARY KEY, owner TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_sync_setting_history (
                profile TEXT NOT NULL, id TEXT PRIMARY KEY, created INTEGER NOT NULL,
                item_count INTEGER NOT NULL, payload BLOB NOT NULL
             );
             CREATE TRIGGER IF NOT EXISTS browser_sync_drop_settings
             AFTER DELETE ON browser_sync_bindings BEGIN
                DELETE FROM browser_sync_setting_history WHERE profile = OLD.profile;
             END;
             CREATE TRIGGER IF NOT EXISTS browser_sync_revoke_settings
             AFTER UPDATE OF generation ON browser_sync_bindings WHEN OLD.generation <> NEW.generation BEGIN
                DELETE FROM browser_sync_setting_history WHERE profile = OLD.profile;
             END;
             CREATE TABLE IF NOT EXISTS browser_sync_history (
                profile TEXT NOT NULL, id TEXT PRIMARY KEY, created INTEGER NOT NULL,
                item_count INTEGER NOT NULL, payload BLOB NOT NULL
             );
             CREATE INDEX IF NOT EXISTS browser_sync_history_profile ON browser_sync_history(profile);
             CREATE TRIGGER IF NOT EXISTS browser_sync_forget_history
             AFTER DELETE ON browser_sync_bookmark_scopes BEGIN
                DELETE FROM browser_sync_history WHERE profile = OLD.profile;
             END;
             CREATE TABLE IF NOT EXISTS browser_sync_received_folders (
                profile TEXT NOT NULL, entry TEXT NOT NULL, parent TEXT,
                PRIMARY KEY(profile, entry)
             );
             CREATE TRIGGER IF NOT EXISTS browser_sync_forget_folders
             AFTER DELETE ON browser_sync_bookmark_scopes BEGIN
                DELETE FROM browser_sync_received_folders WHERE profile = OLD.profile;
             END;
             CREATE TABLE IF NOT EXISTS browser_sync_received_links (
                profile TEXT NOT NULL, entry TEXT NOT NULL, parent TEXT,
                title_digest BLOB NOT NULL, url_digest BLOB NOT NULL,
                PRIMARY KEY(profile, entry)
             );
             CREATE TRIGGER IF NOT EXISTS browser_sync_forget_links
             AFTER DELETE ON browser_sync_bookmark_scopes BEGIN
                DELETE FROM browser_sync_received_links WHERE profile = OLD.profile;
             END;",
            )
            .map_err(database_error)
    }

    pub(super) fn sync_binding(&self, profile: Uuid, keys: Box<Keys>) -> Result<Binding, String> {
        let profile_id = profile.to_string();
        self.0
            .execute(
                "INSERT OR IGNORE INTO browser_sync_bindings(profile, generation) VALUES(?1, ?2)",
                params![profile_id, Uuid::new_v4().to_string()],
            )
            .map_err(database_error)?;
        let (generation, peer, sent, received, bookmark_owner) = self.0.query_row(
            "SELECT binding.generation, binding.peer, binding.sent, binding.received, scope.owner
             FROM browser_sync_bindings binding LEFT JOIN browser_sync_bookmark_scopes scope
             ON binding.profile = scope.profile WHERE binding.profile = ?1", [profile_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
        ).map_err(database_error)?;
        let generation = Uuid::parse_str(&generation).map_err(|_| STALE)?;
        let pair = peer
            .map(|data| {
                let peer = serde_json::from_str(&data).map_err(|_| STALE)?;
                Ok::<_, String>(Pair {
                    peer,
                    sent,
                    received,
                    bookmark_owner,
                })
            })
            .transpose()?;
        Ok(Binding {
            local: keys.endpoint(profile, generation),
            keys,
            pair,
        })
    }

    pub(super) fn approve_sync(
        &self,
        owner: &str,
        keys: &Keys,
        local: Endpoint,
        pair: Option<Pair>,
        operation: Operation,
        values: &Value,
    ) -> Result<Value, String> {
        let profile = local.profile.to_string();
        match operation {
            Operation::Pair {
                peer,
                bookmark_scope,
            } => {
                if pair.is_some() {
                    return Err(STALE.into());
                }
                let serialized = serde_json::to_string(&peer).map_err(|_| STALE)?;
                self.0
                    .execute(
                        "UPDATE browser_sync_bindings SET peer = ?2 WHERE profile = ?1",
                        params![profile, serialized],
                    )
                    .map_err(database_error)?;
                if bookmark_scope {
                    if !self.is_current_sync_profile(owner, local.profile)? {
                        return Err(STALE.into());
                    }
                    self.0.execute("INSERT INTO browser_sync_bookmark_scopes(profile, owner) VALUES(?1, ?2)",
                        params![profile, owner]).map_err(database_error)?;
                }
                Ok(json!({ "kind": "pair", "peerFingerprint": peer.fingerprint() }))
            }
            Operation::Send { peer, changes } => {
                let pair = current_pair(pair, &peer)?;
                if changes
                    .iter()
                    .any(|change| values[change.field.key()] != change.value)
                {
                    return Err(STALE.into());
                }
                self.create_sync_transfer(keys, local, pair, Content::Settings, &changes)
            }
            Operation::Receive {
                snapshot,
                keep_version,
                peer,
                sequence,
                fields,
                preview,
            } => {
                let pair = current_pair(pair, &peer)?;
                if let Some(id) = snapshot {
                    if pair.received != sequence {
                        return Err(STALE.into());
                    }
                    self.open_setting_version(&local, id)?;
                } else if sequence <= pair.received {
                    return Err(STALE.into());
                }
                let changed = self.apply_sync_patch_in_transaction(&profile, preview, &fields)?;
                if keep_version {
                    self.save_setting_version(&local, &fields)?;
                }
                if snapshot.is_none() {
                    self.finish_sync_receive(&profile, sequence)?;
                }
                Ok(json!({ "kind": "receive", "changed": changed }))
            }
            Operation::BookmarkSend {
                peer,
                revision,
                tree,
            } => {
                self.require_bookmark_scope(owner, local.profile, pair.as_ref())?;
                let pair = current_pair(pair, &peer)?;
                if self.read_sync_bookmarks(owner)?.revision != revision {
                    return Err(STALE.into());
                }
                self.create_sync_transfer(keys, local, pair, Content::Bookmarks, &tree)
            }
            Operation::BookmarkReceive {
                snapshot,
                keep_version,
                peer,
                sequence,
                revision,
                tree,
                changes,
            } => {
                self.require_bookmark_scope(owner, local.profile, pair.as_ref())?;
                let pair = current_pair(pair, &peer)?;
                let current = self.read_sync_bookmarks(owner)?;
                if current.revision != revision {
                    return Err(STALE.into());
                }
                if let Some(id) = snapshot {
                    if pair.received != sequence {
                        return Err(STALE.into());
                    }
                    self.open_bookmark_version(&local, id)?;
                } else {
                    if sequence <= pair.received {
                        return Err(STALE.into());
                    }
                    self.remember_received_links(&profile, &tree, &current)?;
                }
                let selected = keep_version.then(|| {
                    tree.bookmarks
                        .iter()
                        .map(|b| b.id.clone())
                        .chain(tree.folders.iter().map(|f| f.id.clone()))
                        .collect::<Vec<_>>()
                });
                let next = tree.append(current, changes)?;
                Self::bookmarks_in_transaction(
                    &self.0,
                    owner,
                    bookmarks::Request::Save {
                        expected_revision: revision,
                        folders: next.folders,
                        bookmarks: next.bookmarks,
                    },
                )?;
                if let Some(ids) = selected {
                    self.save_bookmark_version(&local, owner, &ids)?;
                }
                if snapshot.is_none() {
                    self.finish_sync_receive(&profile, sequence)?;
                }
                Ok(json!({ "kind": "receiveBookmarks" }))
            }
            Operation::Revoke(peer) => {
                current_pair(pair, &peer)?;
                self.0.execute(
                    "UPDATE browser_sync_bindings SET generation = ?2, peer = NULL, sent = 0, received = 0 WHERE profile = ?1",
                    params![profile, Uuid::new_v4().to_string()],
                ).map_err(database_error)?;
                self.0
                    .execute(
                        "DELETE FROM browser_sync_bookmark_scopes WHERE profile = ?1",
                        [profile],
                    )
                    .map_err(database_error)?;
                Ok(json!({ "kind": "revoke" }))
            }
        }
    }

    pub(super) fn is_current_sync_profile(
        &self,
        owner: &str,
        profile: Uuid,
    ) -> Result<bool, String> {
        let current = match self.profile_for_window(owner)? {
            Some(profile) => profile.id,
            None => self.default_profile()?,
        };
        Ok(current == profile.to_string())
    }

    pub(super) fn bookmark_scope_matches(
        &self,
        owner: &str,
        profile: Uuid,
        pair: Option<&Pair>,
    ) -> Result<bool, String> {
        Ok(
            pair.and_then(|pair| pair.bookmark_owner.as_deref()) == Some(owner)
                && self.is_current_sync_profile(owner, profile)?,
        )
    }

    pub(super) fn require_bookmark_scope(
        &self,
        owner: &str,
        profile: Uuid,
        pair: Option<&Pair>,
    ) -> Result<(), String> {
        if !self.bookmark_scope_matches(owner, profile, pair)? {
            return Err(WRONG_LIBRARY.into());
        }
        Ok(())
    }

    pub(super) fn read_sync_bookmarks(&self, owner: &str) -> Result<bookmarks::Library, String> {
        Self::bookmarks_in_transaction(&self.0, owner, bookmarks::Request::List)
    }

    fn create_sync_transfer(
        &self,
        keys: &Keys,
        local: Endpoint,
        pair: Pair,
        content: Content,
        source: &impl Serialize,
    ) -> Result<Value, String> {
        let profile = local.profile.to_string();
        let sequence = pair.sent.checked_add(1).ok_or(STALE)?;
        let payload = zeroize::Zeroizing::new(serde_json::to_vec(source).map_err(|_| STALE)?);
        let transfer = crypto::seal(keys, local, pair.peer, sequence, content, &payload)?;
        self.0
            .execute(
                "UPDATE browser_sync_bindings SET sent = ?2 WHERE profile = ?1",
                params![profile, sequence],
            )
            .map_err(database_error)?;
        Ok(json!({ "kind": "send", "transfer": transfer }))
    }

    fn finish_sync_receive(&self, profile: &str, sequence: i64) -> Result<(), String> {
        self.0
            .execute(
                "UPDATE browser_sync_bindings SET received = ?2 WHERE profile = ?1",
                params![profile, sequence],
            )
            .map_err(database_error)?;
        Ok(())
    }
}

fn current_pair(pair: Option<Pair>, peer: &Endpoint) -> Result<Pair, String> {
    pair.filter(|pair| &pair.peer == peer)
        .ok_or_else(|| STALE.into())
}
