//! Explicit, offline handoffs of selected browser preferences between approved profiles.
use super::{
    bookmarks,
    profile_settings::Preview,
    profile_sync_bookmarks::{LinkChanges, LinkChoices, Tree},
    profile_sync_crypto::{self as crypto, Content, Endpoint, Keys},
    Store,
};
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

#[path = "profile_sync_history.rs"]
mod history;
#[path = "profile_sync_identity.rs"]
mod identity;
#[path = "profile_sync_storage.rs"]
mod storage;

use identity::{Identity, RecoveryReview};

pub(super) const STALE: &str = "Browser sync changed; review the operation again";
const APPROVAL: &str = "Confirm the reviewed browser sync operation and device fingerprint";
const NO_PEER: &str = "Pair both browser profiles before transferring settings";
const WRONG_LIBRARY: &str =
    "Pair this browser profile in the window whose bookmarks you want to transfer";
const REVIEW_LIFETIME: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Field {
    UserAgent,
    SearchEngine,
    VerticalTabs,
}

impl Field {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::UserAgent => "userAgent",
            Self::SearchEngine => "searchEngine",
            Self::VerticalTabs => "verticalTabs",
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    field: Field,
    value: Value,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Profiles,
    State {
        profile_id: Uuid,
    },
    PreviewPeer {
        profile_id: Uuid,
        card: String,
    },
    PreviewSend {
        profile_id: Uuid,
        fields: Vec<Field>,
    },
    BookmarkCatalog {
        profile_id: Uuid,
    },
    PreviewBookmarkSend {
        profile_id: Uuid,
        expected_revision: i64,
        bookmark_ids: Vec<String>,
    },
    PreviewSettingHistory {
        profile_id: Uuid,
        snapshot: Uuid,
    },
    PreviewBookmarkHistory {
        profile_id: Uuid,
        snapshot: Uuid,
    },
    PreviewReceive {
        profile_id: Uuid,
        transfer: String,
    },
    PreviewRevoke {
        profile_id: Uuid,
    },
    PreviewRecovery {
        profile_id: Uuid,
    },
    ApproveRecovery {
        profile_id: Uuid,
        review_id: Uuid,
        confirmed: bool,
    },
    Approve {
        profile_id: Uuid,
        review_id: Uuid,
        fingerprint: String,
        confirmed: bool,
        bookmark_ids: Option<Vec<String>>,
        reviewed_changes: Option<Vec<String>>,
        #[serde(default)]
        conflict_choices: HashMap<String, LinkChoices>,
        #[serde(default)]
        keep_version: bool,
    },
    Cancel {
        review_id: Uuid,
    },
}

struct Pair {
    peer: Endpoint,
    sent: i64,
    received: i64,
    bookmark_owner: Option<String>,
}

struct Binding {
    keys: Box<Keys>,
    local: Endpoint,
    pair: Option<Pair>,
}

enum Operation {
    Pair {
        peer: Endpoint,
        bookmark_scope: bool,
    },
    Send {
        peer: Endpoint,
        changes: Vec<Change>,
    },
    Receive {
        snapshot: Option<Uuid>,
        keep_version: bool,
        peer: Endpoint,
        sequence: i64,
        fields: Vec<Field>,
        preview: Preview,
    },
    BookmarkSend {
        peer: Endpoint,
        revision: i64,
        tree: Tree,
    },
    BookmarkReceive {
        snapshot: Option<Uuid>,
        keep_version: bool,
        peer: Endpoint,
        sequence: i64,
        revision: i64,
        tree: Tree,
        changes: LinkChanges,
    },
    Revoke(Endpoint),
}

impl Operation {
    fn peer(&self) -> &Endpoint {
        match self {
            Self::Pair { peer, .. }
            | Self::Send { peer, .. }
            | Self::Receive { peer, .. }
            | Self::BookmarkSend { peer, .. }
            | Self::BookmarkReceive { peer, .. }
            | Self::Revoke(peer) => peer,
        }
    }

    fn apply_selection(
        mut self,
        selected: Option<Vec<String>>,
        reviewed: Option<Vec<String>>,
        mut choices: HashMap<String, LinkChoices>,
        keep_version: bool,
    ) -> Result<Self, String> {
        let mut reviewed = reviewed.unwrap_or_default();
        if let Self::Receive {
            keep_version: keep,
            snapshot,
            ..
        } = &mut self
        {
            *keep = keep_version || snapshot.is_some();
        } else if keep_version && !matches!(self, Self::BookmarkReceive { .. }) {
            return Err(APPROVAL.into());
        }
        if (!reviewed.is_empty() || !choices.is_empty())
            && !matches!(self, Self::BookmarkReceive { .. })
        {
            return Err(APPROVAL.into());
        }
        match (self, selected) {
            (
                Self::BookmarkReceive {
                    snapshot,
                    keep_version: _,
                    peer,
                    sequence,
                    revision,
                    tree,
                    mut changes,
                },
                Some(ids),
            ) => {
                let tree = Tree::select(tree.into_library(), &ids)?;
                changes.retain(|id, _| ids.contains(id));
                reviewed.sort();
                if !changes.keys().eq(reviewed.iter())
                    || !changes
                        .iter_mut()
                        .all(|(id, change)| change.resolve(choices.remove(id)))
                    || !choices.is_empty()
                {
                    return Err(APPROVAL.into());
                }
                Ok(Self::BookmarkReceive {
                    snapshot,
                    keep_version: keep_version || snapshot.is_some(),
                    changes,
                    peer,
                    sequence,
                    revision,
                    tree,
                })
            }
            (Self::BookmarkReceive { .. }, None) | (_, Some(_)) => Err(APPROVAL.into()),
            (operation, None) => Ok(operation),
        }
    }
}

struct Review {
    id: Uuid,
    local: Endpoint,
    created: Instant,
    operation: Operation,
}

#[derive(Default)]
pub(crate) struct Reviews {
    operations: HashMap<String, Review>,
    recovery: HashMap<String, RecoveryReview>,
}

impl Reviews {
    fn clear_owner(&mut self, owner: &str) {
        self.operations.remove(owner);
        self.recovery.remove(owner);
    }

    fn add(&mut self, owner: &str, local: Endpoint, operation: Operation, preview: Value) -> Value {
        let id = Uuid::new_v4();
        let response = json!({
            "reviewId": id,
            "profileId": local.profile,
            "peerFingerprint": operation.peer().fingerprint(),
            "peerProfileId": operation.peer().profile,
            "preview": preview,
        });
        self.clear_owner(owner);
        self.operations.insert(
            owner.into(),
            Review {
                id,
                local,
                created: Instant::now(),
                operation,
            },
        );
        response
    }

    fn take(
        &mut self,
        owner: &str,
        local: &Endpoint,
        id: Uuid,
        fingerprint: &str,
        confirmed: bool,
    ) -> Result<Operation, String> {
        let review = self
            .operations
            .get(owner)
            .filter(|review| review.id == id && &review.local == local)
            .ok_or(STALE)?;
        if !confirmed || fingerprint != review.operation.peer().fingerprint() {
            return Err(APPROVAL.into());
        }
        Ok(self.operations.remove(owner).ok_or(STALE)?.operation)
    }
}

impl Store {
    pub(crate) fn handle_profile_sync(
        &self,
        owner: &str,
        request: Request,
        reviews: &mut Reviews,
    ) -> Result<Value, String> {
        reviews
            .operations
            .retain(|_, review| review.created.elapsed() < REVIEW_LIFETIME);
        reviews
            .recovery
            .retain(|_, review| review.created.elapsed() < REVIEW_LIFETIME);
        let profile = match &request {
            Request::Profiles => return self.portable_profile_list(owner),
            Request::Cancel { review_id } => {
                if reviews
                    .operations
                    .get(owner)
                    .is_some_and(|review| &review.id == review_id)
                    || reviews
                        .recovery
                        .get(owner)
                        .is_some_and(|review| &review.id == review_id)
                {
                    reviews.clear_owner(owner);
                }
                return Ok(Value::Null);
            }
            Request::State { profile_id }
            | Request::PreviewPeer { profile_id, .. }
            | Request::PreviewSend { profile_id, .. }
            | Request::BookmarkCatalog { profile_id }
            | Request::PreviewBookmarkSend { profile_id, .. }
            | Request::PreviewSettingHistory { profile_id, .. }
            | Request::PreviewBookmarkHistory { profile_id, .. }
            | Request::PreviewReceive { profile_id, .. }
            | Request::PreviewRevoke { profile_id }
            | Request::PreviewRecovery { profile_id }
            | Request::ApproveRecovery { profile_id, .. }
            | Request::Approve { profile_id, .. } => *profile_id,
        };
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)
            .map_err(database_error)?;
        // Only these normal-window commands create device metadata. A profile must still exist.
        let values = self.sync_portable_values(&profile.to_string())?;
        self.prepare_sync_storage()?;
        let recovery_request = matches!(
            request,
            Request::PreviewRecovery { .. } | Request::ApproveRecovery { .. }
        );
        let keys = match self.sync_identity()? {
            Identity::RequiresRecovery(cause, protected) => {
                let (response, recovered) =
                    self.handle_identity_recovery(owner, request, reviews, cause, protected)?;
                if recovered {
                    tx.commit().map_err(database_error)?;
                    *reviews = Reviews::default();
                }
                return Ok(response);
            }
            _ if recovery_request => return Err(STALE.into()),
            Identity::Ready(keys) => keys,
            Identity::FirstRun => Box::new(self.create_sync_identity()?),
        };
        let Binding { keys, local, pair } = self.sync_binding(profile, keys)?;
        let response = match request {
            Request::State { .. } => {
                reviews.clear_owner(owner);
                let bookmark_scope = self.is_current_sync_profile(owner, profile)?;
                let bookmark_ready = self.bookmark_scope_matches(owner, profile, pair.as_ref())?;
                json!({
                    "deviceFingerprint": local.fingerprint(),
                    "card": crypto::card(&keys, local)?,
                    "peerFingerprint": pair.as_ref().map(|pair| pair.peer.fingerprint()),
                    "settingHistory": if pair.is_some() { self.setting_history(profile)? } else { Vec::new() },
                    "peerProfileId": pair.map(|pair| pair.peer.profile),
                    "bookmarkScope": bookmark_scope,
                    "bookmarkReady": bookmark_ready,
                    "bookmarkHistory": if bookmark_ready { self.bookmark_history(profile)? } else { Vec::new() },
                })
            }
            Request::PreviewPeer { card, .. } => {
                if pair.is_some() {
                    return Err(
                        "Revoke the current browser sync device before pairing another".into(),
                    );
                }
                let peer = crypto::open_card(&card)?;
                if peer.fingerprint() == local.fingerprint() {
                    return Err("Select a different device to pair".into());
                }
                let bookmark_scope = self.is_current_sync_profile(owner, profile)?;
                reviews.add(
                    owner,
                    local,
                    Operation::Pair {
                        peer,
                        bookmark_scope,
                    },
                    json!({ "kind": "pair", "bookmarkScope": bookmark_scope }),
                )
            }
            Request::PreviewSend { fields, .. } => {
                let Pair { peer, .. } = pair.ok_or(NO_PEER)?;
                check_fields(fields.iter().copied())?;
                let changes = fields
                    .into_iter()
                    .map(|field| Change {
                        field,
                        value: values[field.key()].clone(),
                    })
                    .collect::<Vec<_>>();
                let preview = json!({ "kind": "send", "changes": &changes });
                reviews.add(owner, local, Operation::Send { peer, changes }, preview)
            }
            Request::BookmarkCatalog { .. } => {
                self.require_bookmark_scope(owner, profile, pair.as_ref())?;
                let current = self.read_sync_bookmarks(owner)?;
                let revision = current.revision;
                json!({ "revision": revision, "tree": Tree::catalog(current)? })
            }
            Request::PreviewBookmarkSend {
                expected_revision,
                bookmark_ids,
                ..
            } => {
                self.require_bookmark_scope(owner, profile, pair.as_ref())?;
                let Pair { peer, .. } = pair.ok_or(NO_PEER)?;
                let current = self.read_sync_bookmarks(owner)?;
                if current.revision != expected_revision {
                    return Err(STALE.into());
                }
                let tree = Tree::select(current, &bookmark_ids)?;
                let size = serde_json::to_vec(&tree).map_err(|_| STALE)?.len();
                if size > Content::Bookmarks.max_payload() {
                    return Err("Choose fewer bookmarks for this transfer".into());
                }
                let preview = json!({ "kind": "sendBookmarks", "tree": &tree });
                reviews.add(
                    owner,
                    local,
                    Operation::BookmarkSend {
                        peer,
                        revision: expected_revision,
                        tree,
                    },
                    preview,
                )
            }
            Request::PreviewSettingHistory { snapshot, .. } => {
                let Pair { peer, received, .. } = pair.ok_or(NO_PEER)?;
                let changes = self.open_setting_version(&local, snapshot)?;
                let (operation, preview) = self.review_settings(
                    profile,
                    &values,
                    peer,
                    received,
                    changes,
                    Some(snapshot),
                )?;
                reviews.add(owner, local, operation, preview)
            }
            Request::PreviewBookmarkHistory { snapshot, .. } => {
                self.require_bookmark_scope(owner, profile, pair.as_ref())?;
                let Pair { peer, received, .. } = pair.ok_or(NO_PEER)?;
                let tree = self.open_bookmark_version(&local, snapshot)?;
                let operation = self.review_bookmark_tree(
                    owner,
                    peer,
                    received,
                    tree,
                    Some(snapshot),
                    profile,
                )?;
                reviews.add(owner, local, operation.0, operation.1)
            }
            Request::PreviewReceive { transfer, .. } => {
                let Pair { peer, received, .. } = pair.as_ref().ok_or(NO_PEER)?;
                let incoming = crypto::open(&keys, &local, peer, *received, &transfer)?;
                let sequence = incoming.sequence;
                let peer = peer.clone();
                match incoming.content {
                    Content::Bookmarks => {
                        self.require_bookmark_scope(owner, profile, pair.as_ref())?;
                        let tree: Tree = serde_json::from_slice(&incoming.payload)
                            .map_err(|_| "Invalid bookmark transfer")?;
                        tree.validate()?;
                        let (operation, preview) =
                            self.review_bookmark_tree(owner, peer, sequence, tree, None, profile)?;
                        reviews.add(owner, local, operation, preview)
                    }
                    Content::Settings => {
                        let changes: Vec<Change> = serde_json::from_slice(&incoming.payload)
                            .map_err(|_| "Invalid browser settings transfer")?;
                        let (operation, preview) =
                            self.review_settings(profile, &values, peer, sequence, changes, None)?;
                        reviews.add(owner, local, operation, preview)
                    }
                }
            }
            Request::PreviewRevoke { .. } => {
                let Pair { peer, .. } = pair.ok_or(NO_PEER)?;
                reviews.add(
                    owner,
                    local,
                    Operation::Revoke(peer),
                    json!({ "kind": "revoke" }),
                )
            }
            Request::Approve {
                review_id,
                fingerprint,
                confirmed,
                bookmark_ids,
                reviewed_changes,
                conflict_choices,
                keep_version,
                ..
            } => {
                let operation = reviews
                    .take(owner, &local, review_id, &fingerprint, confirmed)?
                    .apply_selection(
                        bookmark_ids,
                        reviewed_changes,
                        conflict_choices,
                        keep_version,
                    )?;
                self.approve_sync(owner, &keys, local, pair, operation, &values)?
            }
            Request::Profiles
            | Request::Cancel { .. }
            | Request::PreviewRecovery { .. }
            | Request::ApproveRecovery { .. } => {
                unreachable!("handled before opening the normal sync binding")
            }
        };
        tx.commit().map_err(database_error)?;
        Ok(response)
    }
}

fn check_fields(fields: impl Iterator<Item = Field>) -> Result<(), String> {
    let mut seen = std::collections::HashSet::with_capacity(3);
    for field in fields {
        if !seen.insert(field) {
            return Err("Choose each browser sync setting once".into());
        }
    }
    if seen.is_empty() {
        return Err("Choose at least one browser sync setting".into());
    }
    Ok(())
}

fn database_error(_: rusqlite::Error) -> String {
    "Browser profile sync storage is unavailable".into()
}

#[cfg(test)]
#[path = "profile_sync_tests.rs"]
mod tests;
