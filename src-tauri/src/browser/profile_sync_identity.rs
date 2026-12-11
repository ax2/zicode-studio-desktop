//! Recovery is local to the shared sync identity, not browser profile contents.
use super::{database_error, Keys, Request, Reviews, Store, STALE};
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashSet, time::Instant};
use uuid::Uuid;

type ProtectedIdentity = (Vec<u8>, Vec<u8>);
type SavedBinding = (String, String, Option<String>, i64, i64);

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Cause {
    KeyUnreadable,
    KeyMissingWithSyncState,
}

pub(super) enum Identity {
    Ready(Box<Keys>),
    FirstRun,
    RequiresRecovery(Cause, Option<ProtectedIdentity>),
}

#[derive(PartialEq, Eq)]
struct Snapshot {
    protected: Option<ProtectedIdentity>,
    bindings: Vec<SavedBinding>,
    bookmark_scopes: Vec<(String, String)>,
}

pub(super) struct RecoveryReview {
    pub(super) id: Uuid,
    pub(super) created: Instant,
    profile: Uuid,
    snapshot: Snapshot,
}

impl Store {
    pub(super) fn sync_identity(&self) -> Result<Identity, String> {
        let protected = self
            .0
            .query_row(
                "SELECT signing, exchange FROM browser_sync_device WHERE id = 1",
                [],
                |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(database_error)?;
        if let Some((signing, exchange)) = protected {
            return Ok(match Keys::unprotect(&signing, &exchange) {
                Ok(keys) => Identity::Ready(Box::new(keys)),
                Err(_) => {
                    Identity::RequiresRecovery(Cause::KeyUnreadable, Some((signing, exchange)))
                }
            });
        }
        let has_saved_state = self
            .0
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM browser_sync_bindings)
                     OR EXISTS(SELECT 1 FROM browser_sync_bookmark_scopes)",
                [],
                |row| row.get(0),
            )
            .map_err(database_error)?;
        Ok(if has_saved_state {
            Identity::RequiresRecovery(Cause::KeyMissingWithSyncState, None)
        } else {
            Identity::FirstRun
        })
    }

    pub(super) fn create_sync_identity(&self) -> Result<Keys, String> {
        let keys = Keys::generate()?;
        let (signing, exchange) = keys.protect()?;
        self.0
            .execute(
                "INSERT INTO browser_sync_device VALUES(1, ?1, ?2)
                 ON CONFLICT(id) DO UPDATE SET signing = excluded.signing, exchange = excluded.exchange",
                params![signing, exchange],
            )
            .map_err(database_error)?;
        Ok(keys)
    }

    pub(super) fn handle_identity_recovery(
        &self,
        owner: &str,
        request: Request,
        reviews: &mut Reviews,
        cause: Cause,
        protected: Option<ProtectedIdentity>,
    ) -> Result<(Value, bool), String> {
        match request {
            Request::State { profile_id } => {
                reviews.clear_owner(owner);
                Ok((
                    json!({ "identityRecovery": cause,
                    "canReviewRecovery": self.is_current_sync_profile(owner, profile_id)? }),
                    false,
                ))
            }
            Request::PreviewRecovery { profile_id } => {
                if !self.is_current_sync_profile(owner, profile_id)? {
                    return Err(STALE.into());
                }
                let snapshot = self.sync_recovery_snapshot(protected)?;
                let affected_profile_count = snapshot
                    .bindings
                    .iter()
                    .map(|row| &row.0)
                    .chain(snapshot.bookmark_scopes.iter().map(|row| &row.0))
                    .collect::<HashSet<_>>()
                    .len();
                reviews.clear_owner(owner);
                let id = Uuid::new_v4();
                reviews.recovery.insert(
                    owner.into(),
                    RecoveryReview {
                        id,
                        created: Instant::now(),
                        profile: profile_id,
                        snapshot,
                    },
                );
                Ok((
                    json!({ "reviewId": id, "profileId": profile_id, "identityRecovery": cause,
                    "affectedProfileCount": affected_profile_count }),
                    false,
                ))
            }
            Request::ApproveRecovery {
                profile_id,
                review_id,
                confirmed,
            } => {
                let review = reviews
                    .recovery
                    .get(owner)
                    .filter(|review| review.id == review_id && review.profile == profile_id)
                    .ok_or(STALE)?;
                if !confirmed {
                    return Err("Confirm that all browser sync pairings on this device must be set up again".into());
                }
                if !self.is_current_sync_profile(owner, profile_id)?
                    || review.snapshot != self.sync_recovery_snapshot(protected)?
                {
                    return Err(STALE.into());
                }
                // The caller holds the same immediate transaction for comparison and all writes.
                // Generate and protect before touching any old pairing rows.
                self.create_sync_identity()?;
                self.0
                    .execute("DELETE FROM browser_sync_bindings", [])
                    .map_err(database_error)?;
                self.0
                    .execute("DELETE FROM browser_sync_bookmark_scopes", [])
                    .map_err(database_error)?;
                Ok((json!({ "kind": "identityRecovered" }), true))
            }
            _ => Err("Review browser sync identity recovery before transferring or pairing".into()),
        }
    }

    fn sync_recovery_snapshot(
        &self,
        protected: Option<ProtectedIdentity>,
    ) -> Result<Snapshot, String> {
        let mut bindings = self.0.prepare(
            "SELECT profile, generation, peer, sent, received FROM browser_sync_bindings ORDER BY profile"
        ).map_err(database_error)?;
        let bindings = bindings
            .query_map([], |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                ))
            })
            .map_err(database_error)?
            .collect::<Result<_, _>>()
            .map_err(database_error)?;
        let mut scopes = self
            .0
            .prepare("SELECT profile, owner FROM browser_sync_bookmark_scopes ORDER BY profile")
            .map_err(database_error)?;
        let bookmark_scopes = scopes
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(database_error)?
            .collect::<Result<_, _>>()
            .map_err(database_error)?;
        Ok(Snapshot {
            protected,
            bindings,
            bookmark_scopes,
        })
    }
}
