mod review;

use super::{
    crypto::digest,
    merge::merge,
    model::{validate_snapshot, ObjectRef},
    webdav::WebDav,
    Manifest, Snapshot, SyncError, SyncKey, SyncOutcome, MAX_INDEX_BYTES, MAX_OBJECT_BYTES,
    MAX_SNAPSHOT_BYTES,
};
use crate::notes_vault::{BaselineUpdate, NotesVault, Transfer};
use futures_util::{stream::FuturesUnordered, StreamExt};
use std::collections::BTreeMap;
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;

type CurrentGuard = Box<dyn Fn() -> Result<Box<dyn Send>, SyncError> + Send + Sync>;
type ObjectRecords<'a> = Vec<(&'a String, &'a str)>;
const MAX_CONCURRENT_OBJECT_DOWNLOADS: usize = 4;

pub struct SyncRepository {
    dav: WebDav,
    vault_id: String,
    key: SyncKey,
    initialized: OnceCell<()>,
    current: Option<CurrentGuard>,
    _destination_lease: Option<std::fs::File>,
}

impl SyncRepository {
    /// Build a connection without sending requests. A saved-vault run consults
    /// its persisted retry deadline before establishing the WebDAV session.
    pub(crate) fn configured(
        endpoint: &str,
        username: String,
        password: String,
        vault_id: &str,
        key: SyncKey,
    ) -> Result<Self, SyncError> {
        Manifest::empty(vault_id)?;
        Ok(Self {
            dav: WebDav::new(endpoint, username, password, vault_id)?,
            vault_id: vault_id.to_owned(),
            key,
            initialized: OnceCell::new(),
            current: None,
            _destination_lease: None,
        })
    }

    pub(crate) fn destination_scope(&self) -> String { self.dav.scope() }

    pub(crate) fn with_destination_lease(mut self, lease: std::fs::File) -> Self {
        self._destination_lease = Some(lease);
        self
    }

    #[cfg(test)]
    pub(super) async fn connect_fixture(
        dav: WebDav,
        vault_id: &str,
        key: SyncKey,
    ) -> Result<Self, SyncError> {
        let repository = Self {
            dav,
            vault_id: vault_id.to_owned(),
            key,
            initialized: OnceCell::new(),
            current: None,
            _destination_lease: None,
        };
        repository.initialize().await?;
        Ok(repository)
    }

    #[cfg(test)]
    pub async fn connect(
        endpoint: &str,
        username: String,
        password: String,
        vault_id: &str,
        key: SyncKey,
    ) -> Result<Self, SyncError> {
        let repository = Self::configured(endpoint, username, password, vault_id, key)?;
        repository.initialize().await?;
        Ok(repository)
    }

    /// The desktop caller rechecks destination revision and authorization before
    /// capture and before applying any downloaded result to local saved notes.
    pub(crate) fn with_guard(
        mut self,
        guard: impl Fn() -> Result<Box<dyn Send>, SyncError> + Send + Sync + 'static,
    ) -> Self {
        self.current = Some(Box::new(guard));
        self
    }

    fn lock_current(&self) -> Result<Box<dyn Send>, SyncError> {
        self.current
            .as_ref()
            .map_or_else(|| Ok(Box::new(()) as Box<dyn Send>), |guard| guard())
    }

    async fn initialize(&self) -> Result<(), SyncError> {
        self.initialized
            .get_or_try_init(|| self.dav.initialize())
            .await?;
        Ok(())
    }

    #[cfg(test)]
    pub async fn synchronize(
        &self,
        base: &Manifest,
        local: &Snapshot,
    ) -> Result<SyncOutcome, SyncError> {
        self.synchronize_inner(base, local, None).await
    }

    /// Synchronize the saved projection of an explicitly selected workspace.
    /// Use a workspace lock only for capture and apply. The independent
    /// transfer lease is the only lock held while waiting on WebDAV.
    pub(crate) async fn synchronize_saved(
        &self,
        storage: &NotesVault,
        workspace_id: &str,
        cancel: &CancellationToken,
    ) -> Result<SyncOutcome, SyncError> {
        if cancel.is_cancelled() {
            return Err(SyncError::Cancelled);
        }
        let (transfer, local) = {
            let _current = self.lock_current()?;
            let vault = storage.scope_for_sync(workspace_id)?;
            let transfer = vault.lock_sync_transfer(&self.dav.scope())?;
            transfer.check_backoff()?;
            let local = vault.capture_sync().map_err(|_| SyncError::LocalStorage)?;
            (transfer, local)
        };
        let base = self.load_baseline(&transfer)?;
        transfer.retain_saved(&local.records)?;
        let run = async {
            self.initialize().await?;
            self.synchronize_inner(&base, &local.records, Some(&transfer))
                .await
        };
        let result = tokio::select! {
            biased;
            () = cancel.cancelled() => Err(SyncError::Cancelled),
            result = run => result,
        };
        let mut outcome = match result {
            Err(SyncError::RateLimited {
                retry_after_seconds,
                ..
            }) => {
                let retry_at = transfer.defer(retry_after_seconds)?;
                return Err(SyncError::RateLimited {
                    retry_after_seconds,
                    retry_at_unix_seconds: Some(retry_at),
                });
            }
            other => other?,
        };
        let _current = self.lock_current()?;
        if cancel.is_cancelled() {
            return Err(SyncError::Cancelled);
        }
        if let SyncOutcome::Conflicts(pending) = &mut outcome {
            pending.saved = Some(super::resolution::SavedConflict {
                workspace_id: workspace_id.to_owned(),
                local_revision: local.revision.clone(),
                baseline_digest: Self::manifest_digest(&base)?,
                binding: transfer.binding()?,
            });
        }
        if let SyncOutcome::Synced {
            manifest,
            snapshot,
            local_changed,
        } = &mut outcome
        {
            let vault = storage.scope_for_sync(workspace_id)?;
            transfer.check_vault(&vault)?;
            let applied = if *manifest == base {
                vault.apply_sync(&local.revision, snapshot)
            } else {
                let update = self.seal_baseline(&transfer, manifest)?;
                vault.apply_sync_baseline(&local.revision, snapshot, &update)
            };
            let applied = applied.map_err(|error| match error.code {
                "sync_local_changed" => SyncError::LocalChanged,
                _ => SyncError::LocalStorage,
            })?;
            *local_changed = applied.revision != local.revision;
        }
        Ok(outcome)
    }

    fn manifest_digest(manifest: &Manifest) -> Result<String, SyncError> {
        serde_json::to_vec(manifest)
            .map(|bytes| digest(&bytes))
            .map_err(|_| SyncError::InvalidData)
    }

    fn load_baseline(&self, transfer: &Transfer) -> Result<Manifest, SyncError> {
        let Some(ciphertext) = transfer.baseline()? else {
            return Manifest::empty(&self.vault_id);
        };
        let bytes = self
            .key
            .open(&self.vault_id, &Self::baseline_kind(transfer), &ciphertext)?;
        let manifest: Manifest =
            serde_json::from_slice(&bytes).map_err(|_| SyncError::InvalidData)?;
        manifest.validate(&self.vault_id)?;
        Ok(manifest)
    }

    fn seal_baseline(
        &self,
        transfer: &Transfer,
        manifest: &Manifest,
    ) -> Result<BaselineUpdate, SyncError> {
        let bytes = serde_json::to_vec(manifest).map_err(|_| SyncError::InvalidData)?;
        if bytes.len() > MAX_INDEX_BYTES {
            return Err(SyncError::TooLarge);
        }
        let ciphertext = self
            .key
            .seal(&self.vault_id, &Self::baseline_kind(transfer), &bytes)?;
        Ok(BaselineUpdate::new(transfer, ciphertext))
    }

    fn baseline_kind(transfer: &Transfer) -> String {
        format!("baseline/{}", transfer.scope())
    }

    async fn synchronize_inner(
        &self,
        base: &Manifest,
        local: &Snapshot,
        transfer: Option<&Transfer>,
    ) -> Result<SyncOutcome, SyncError> {
        base.validate(&self.vault_id)?;
        validate_snapshot(local)?;
        let resource = self.dav.get("index.zns", MAX_INDEX_BYTES + 44).await?;
        let remote = match &resource {
            None if base.generation != 0 || !base.entries.is_empty() => {
                return Err(SyncError::RemoteReset)
            }
            None => Manifest::empty(&self.vault_id)?,
            Some(r) => {
                let bytes = self.key.open(&self.vault_id, "index", &r.bytes)?;
                let index: Manifest =
                    serde_json::from_slice(&bytes).map_err(|_| SyncError::InvalidData)?;
                index.validate(&self.vault_id)?;
                index
            }
        };
        let downloaded = self.download_snapshot(&remote, transfer).await?;
        let merged = merge(base, local, &downloaded, &remote)?;
        if !merged.conflicts.is_empty() {
            return Ok(SyncOutcome::Conflicts(Box::new(super::PendingMerge {
                conflicts: merged.conflicts,
                automatic: merged.snapshot,
                head: remote,
                remote_snapshot: downloaded,
                saved: None,
            })));
        }
        validate_snapshot(&merged.snapshot)?;
        let mut next = remote.clone();
        for id in merged.ids {
            match merged.snapshot.get(&id) {
                None => {
                    next.entries.insert(id, None);
                }
                Some(bytes) => {
                    let content_hash = digest(bytes);
                    if next
                        .entries
                        .get(&id)
                        .and_then(Option::as_ref)
                        .is_some_and(|r| r.content_hash == content_hash)
                    {
                        continue;
                    }
                    let object_hash = self.upload_object(&content_hash, bytes, transfer).await?;
                    next.entries.insert(
                        id,
                        Some(ObjectRef {
                            content_hash,
                            object_hash,
                        }),
                    );
                }
            }
        }
        if next.entries != remote.entries {
            next.generation = remote
                .generation
                .checked_add(1)
                .ok_or(SyncError::InvalidData)?;
            let bytes = serde_json::to_vec(&next).map_err(|_| SyncError::InvalidData)?;
            if bytes.len() > MAX_INDEX_BYTES {
                return Err(SyncError::TooLarge);
            }
            let sealed = self.key.seal(&self.vault_id, "index", &bytes)?;
            drop(self.lock_current()?);
            self.dav
                .commit(sealed, resource.as_ref().map(|r| r.etag.as_str()))
                .await?;
        }
        Ok(SyncOutcome::Synced {
            manifest: next,
            snapshot: merged.snapshot,
            local_changed: false,
        })
    }

    async fn download_snapshot(
        &self,
        manifest: &Manifest,
        transfer: Option<&Transfer>,
    ) -> Result<Snapshot, SyncError> {
        // One request per encrypted object, even when several records reference it.
        let mut objects: BTreeMap<&str, ObjectRecords<'_>> = BTreeMap::new();
        for (id, reference) in &manifest.entries {
            if let Some(reference) = reference {
                objects
                    .entry(&reference.object_hash)
                    .or_default()
                    .push((id, &reference.content_hash));
            }
        }
        let serial = match transfer {
            Some(transfer) => transfer.requires_serial_downloads()?,
            None => false,
        };
        let parallel = !serial && objects.len() > 1;
        let limit = if parallel {
            MAX_CONCURRENT_OBJECT_DOWNLOADS
        } else {
            1
        };
        let mut objects = objects.into_iter();
        let mut requests = FuturesUnordered::new();
        for (object_hash, records) in objects.by_ref().take(limit) {
            requests.push(self.download_object(object_hash, records));
        }
        let mut downloaded = Snapshot::new();
        let mut total = 0usize;
        while let Some(result) = requests.next().await {
            if parallel && matches!(result, Err(SyncError::RateLimited { .. })) {
                if let Some(transfer) = transfer {
                    // Honor the existing retry deadline and use serial reads for this destination.
                    transfer.record_parallel_download_throttle()?;
                }
            }
            let (mut records, bytes) = result?;
            let size = bytes
                .len()
                .checked_mul(records.len())
                .ok_or(SyncError::TooLarge)?;
            total = total.checked_add(size).ok_or(SyncError::TooLarge)?;
            if total > MAX_SNAPSHOT_BYTES {
                return Err(SyncError::TooLarge);
            }
            if let Some((last, _)) = records.pop() {
                for (id, _) in records {
                    downloaded.insert(id.clone(), bytes.clone());
                }
                downloaded.insert(last.clone(), bytes);
            }
            if let Some((object_hash, records)) = objects.next() {
                requests.push(self.download_object(object_hash, records));
            }
        }
        Ok(downloaded)
    }

    async fn download_object<'a>(
        &self,
        object_hash: &str,
        records: ObjectRecords<'a>,
    ) -> Result<(ObjectRecords<'a>, Vec<u8>), SyncError> {
        let object = self
            .dav
            .get(&format!("objects/{object_hash}"), MAX_OBJECT_BYTES + 44)
            .await?
            .ok_or(SyncError::InvalidData)?;
        if digest(&object.bytes) != object_hash {
            return Err(SyncError::InvalidData);
        }
        let bytes = self.key.open(&self.vault_id, "object", &object.bytes)?;
        let content_hash = digest(&bytes);
        if records
            .iter()
            .any(|(_, expected)| *expected != content_hash)
        {
            return Err(SyncError::InvalidData);
        }
        Ok((records, bytes))
    }

    // Both cached retries and freshly encrypted objects cross the same consent
    // boundary. Never keep the settings lease across the network await.
    async fn put_current_object(&self, path: &str, sealed: Vec<u8>) -> Result<(), SyncError> {
        drop(self.lock_current()?);
        self.dav.create_object(path, sealed).await
    }

    async fn upload_object(
        &self,
        content_hash: &str,
        bytes: &[u8],
        transfer: Option<&Transfer>,
    ) -> Result<String, SyncError> {
        // Validate an existing spool file with the active key and exact saved bytes.
        // A wrong key or filesystem corruption never reaches the remote endpoint.
        if let Some(transfer) = transfer {
            if let Some(sealed) = transfer.get(content_hash)? {
                if self.key.open(&self.vault_id, "object", &sealed)? != bytes {
                    return Err(SyncError::InvalidData);
                }
                let object_hash = digest(&sealed);
                let path = format!("objects/{object_hash}");
                if let Some(existing) = self.dav.get(&path, sealed.len()).await? {
                    if existing.bytes != sealed {
                        return Err(SyncError::InvalidData);
                    }
                } else {
                    self.put_current_object(&path, sealed).await?;
                }
                return Ok(object_hash);
            }
        }
        let sealed = self.key.seal(&self.vault_id, "object", bytes)?;
        let object_hash = digest(&sealed);
        if let Some(transfer) = transfer {
            transfer.put(content_hash, &sealed)?;
        }
        // Immutable content first. Interrupted upload cannot publish a dangling index.
        self.put_current_object(&format!("objects/{object_hash}"), sealed)
            .await?;
        Ok(object_hash)
    }
}
