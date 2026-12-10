//! Explicit, offline handoffs of selected browser preferences between approved profiles.
use super::{
    profile_settings::Preview,
    profile_sync_crypto::{self as crypto, Endpoint, Keys},
    Store,
};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

const STALE: &str = "Browser sync changed; review the operation again";
const APPROVAL: &str = "Confirm the reviewed browser sync operation and device fingerprint";
const NO_PEER: &str = "Pair both browser profiles before transferring settings";
const REVIEW_LIFETIME: Duration = Duration::from_secs(300);

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Field {
    UserAgent,
    SearchEngine,
    VerticalTabs,
}

impl Field {
    fn key(self) -> &'static str {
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
    PreviewReceive {
        profile_id: Uuid,
        transfer: String,
    },
    PreviewRevoke {
        profile_id: Uuid,
    },
    Approve {
        profile_id: Uuid,
        review_id: Uuid,
        fingerprint: String,
        confirmed: bool,
    },
    Cancel {
        review_id: Uuid,
    },
}

struct Pair {
    peer: Endpoint,
    sent: i64,
    received: i64,
}

struct Binding {
    keys: Keys,
    local: Endpoint,
    pair: Option<Pair>,
}

enum Operation {
    Pair(Endpoint),
    Send {
        peer: Endpoint,
        changes: Vec<Change>,
    },
    Receive {
        peer: Endpoint,
        sequence: i64,
        preview: Preview,
    },
    Revoke(Endpoint),
}

impl Operation {
    fn peer(&self) -> &Endpoint {
        match self {
            Self::Pair(peer)
            | Self::Send { peer, .. }
            | Self::Receive { peer, .. }
            | Self::Revoke(peer) => peer,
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
pub(crate) struct Reviews(HashMap<String, Review>);

impl Reviews {
    fn add(&mut self, owner: &str, local: Endpoint, operation: Operation, preview: Value) -> Value {
        let id = Uuid::new_v4();
        let response = json!({
            "reviewId": id,
            "profileId": local.profile,
            "peerFingerprint": operation.peer().fingerprint(),
            "peerProfileId": operation.peer().profile,
            "preview": preview,
        });
        self.0.insert(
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
            .0
            .get(owner)
            .filter(|review| review.id == id && &review.local == local)
            .ok_or(STALE)?;
        if !confirmed || fingerprint != review.operation.peer().fingerprint() {
            return Err(APPROVAL.into());
        }
        Ok(self.0.remove(owner).ok_or(STALE)?.operation)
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
            .0
            .retain(|_, review| review.created.elapsed() < REVIEW_LIFETIME);
        let profile = match &request {
            Request::Profiles => return self.portable_profile_list(owner),
            Request::Cancel { review_id } => {
                if reviews
                    .0
                    .get(owner)
                    .is_some_and(|review| &review.id == review_id)
                {
                    reviews.0.remove(owner);
                }
                return Ok(Value::Null);
            }
            Request::State { profile_id }
            | Request::PreviewPeer { profile_id, .. }
            | Request::PreviewSend { profile_id, .. }
            | Request::PreviewReceive { profile_id, .. }
            | Request::PreviewRevoke { profile_id }
            | Request::Approve { profile_id, .. } => *profile_id,
        };
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)
            .map_err(database_error)?;
        // Only these normal-window commands create device metadata. A profile must still exist.
        let values = self.sync_portable_values(&profile.to_string())?;
        let Binding { keys, local, pair } = self.sync_binding(profile)?;
        let response = match request {
            Request::State { .. } => {
                reviews.0.remove(owner);
                json!({
                    "deviceFingerprint": local.fingerprint(),
                    "card": crypto::card(&keys, local)?,
                    "peerFingerprint": pair.as_ref().map(|pair| pair.peer.fingerprint()),
                    "peerProfileId": pair.map(|pair| pair.peer.profile),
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
                reviews.add(
                    owner,
                    local,
                    Operation::Pair(peer),
                    json!({ "kind": "pair" }),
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
            Request::PreviewReceive { transfer, .. } => {
                let Pair { peer, received, .. } = pair.ok_or(NO_PEER)?;
                let (sequence, payload) = crypto::open(&keys, &local, &peer, received, &transfer)?;
                let changes: Vec<Change> = serde_json::from_slice(&payload)
                    .map_err(|_| "Invalid browser settings transfer")?;
                check_fields(changes.iter().map(|change| change.field))?;
                let preview = self.preview_sync_patch(
                    &profile.to_string(),
                    changes
                        .iter()
                        .map(|change| (change.field.key(), change.value.clone())),
                )?;
                let rows: Vec<_> = changes.into_iter().map(|change| json!({
                    "field": change.field, "current": &values[change.field.key()], "value": change.value,
                })).collect();
                reviews.add(
                    owner,
                    local,
                    Operation::Receive {
                        peer,
                        sequence,
                        preview,
                    },
                    json!({ "kind": "receive", "changes": rows }),
                )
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
                ..
            } => {
                let operation = reviews.take(owner, &local, review_id, &fingerprint, confirmed)?;
                self.approve_sync(&keys, local, pair, operation, &values)?
            }
            Request::Profiles | Request::Cancel { .. } => {
                unreachable!("handled before opening device state")
            }
        };
        tx.commit().map_err(database_error)?;
        Ok(response)
    }

    fn sync_binding(&self, profile: Uuid) -> Result<Binding, String> {
        self.0
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS browser_sync_device (
                id INTEGER PRIMARY KEY CHECK(id = 1), signing BLOB NOT NULL, exchange BLOB NOT NULL
             );
             CREATE TABLE IF NOT EXISTS browser_sync_bindings (
                profile TEXT PRIMARY KEY, generation TEXT NOT NULL, peer TEXT,
                sent INTEGER NOT NULL DEFAULT 0, received INTEGER NOT NULL DEFAULT 0
             );",
            )
            .map_err(database_error)?;
        let keys = match self
            .0
            .query_row(
                "SELECT signing, exchange FROM browser_sync_device WHERE id = 1",
                [],
                |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(database_error)?
        {
            Some((signing, exchange)) => Keys::unprotect(&signing, &exchange)?,
            None => {
                let keys = Keys::generate();
                let (signing, exchange) = keys.protect()?;
                self.0
                    .execute(
                        "INSERT INTO browser_sync_device VALUES(1, ?1, ?2)",
                        params![signing, exchange],
                    )
                    .map_err(database_error)?;
                keys
            }
        };
        let profile_id = profile.to_string();
        self.0
            .execute(
                "INSERT OR IGNORE INTO browser_sync_bindings(profile, generation) VALUES(?1, ?2)",
                params![profile_id, Uuid::new_v4().to_string()],
            )
            .map_err(database_error)?;
        let (generation, peer, sent, received): (String, Option<String>, i64, i64) = self.0.query_row(
            "SELECT generation, peer, sent, received FROM browser_sync_bindings WHERE profile = ?1", [profile_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        ).map_err(database_error)?;
        let generation = Uuid::parse_str(&generation).map_err(|_| STALE)?;
        let pair = peer
            .map(|data| {
                let peer = serde_json::from_str(&data).map_err(|_| STALE)?;
                Ok::<_, String>(Pair {
                    peer,
                    sent,
                    received,
                })
            })
            .transpose()?;
        Ok(Binding {
            local: keys.endpoint(profile, generation),
            keys,
            pair,
        })
    }

    fn approve_sync(
        &self,
        keys: &Keys,
        local: Endpoint,
        pair: Option<Pair>,
        operation: Operation,
        values: &Value,
    ) -> Result<Value, String> {
        let profile = local.profile.to_string();
        match operation {
            Operation::Pair(peer) => {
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
                let sequence = pair.sent.checked_add(1).ok_or(STALE)?;
                let payload =
                    zeroize::Zeroizing::new(serde_json::to_vec(&changes).map_err(|_| STALE)?);
                let transfer = crypto::seal(keys, local, peer, sequence, &payload)?;
                self.0
                    .execute(
                        "UPDATE browser_sync_bindings SET sent = ?2 WHERE profile = ?1",
                        params![profile, sequence],
                    )
                    .map_err(database_error)?;
                Ok(json!({ "kind": "send", "transfer": transfer }))
            }
            Operation::Receive {
                peer,
                sequence,
                preview,
            } => {
                let pair = current_pair(pair, &peer)?;
                if sequence <= pair.received {
                    return Err(STALE.into());
                }
                let changed = self.apply_portable_settings_in_transaction(&profile, preview)?;
                self.0
                    .execute(
                        "UPDATE browser_sync_bindings SET received = ?2 WHERE profile = ?1",
                        params![profile, sequence],
                    )
                    .map_err(database_error)?;
                Ok(json!({ "kind": "receive", "changed": changed }))
            }
            Operation::Revoke(peer) => {
                current_pair(pair, &peer)?;
                self.0.execute(
                    "UPDATE browser_sync_bindings SET generation = ?2, peer = NULL, sent = 0, received = 0 WHERE profile = ?1",
                    params![profile, Uuid::new_v4().to_string()],
                ).map_err(database_error)?;
                Ok(json!({ "kind": "revoke" }))
            }
        }
    }
}

fn current_pair(pair: Option<Pair>, peer: &Endpoint) -> Result<Pair, String> {
    pair.filter(|pair| &pair.peer == peer)
        .ok_or_else(|| STALE.into())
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
