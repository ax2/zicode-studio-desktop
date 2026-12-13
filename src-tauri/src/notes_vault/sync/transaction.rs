mod recovery;

use super::{transfer::BaselineReceipt, *};
use recovery::finish;
pub(super) use recovery::recover;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    id: String,
    old_deleted: Option<bool>,
    new_deleted: Option<bool>,
    old_parts: [Option<String>; 4],
    new_parts: [Option<String>; 4],
    new_full: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Journal {
    version: u32,
    transaction: String,
    plans: Vec<Plan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    order: Option<order::Change>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    baseline: Option<BaselineReceipt>,
}

#[derive(Default)]
pub(super) struct Run {
    #[cfg(test)]
    pub(super) fail_at: Option<usize>,
    pub(super) step: usize,
}

impl Run {
    fn tick(&mut self) -> Result<(), NotesError> {
        self.step += 1;
        #[cfg(test)]
        if self.fail_at == Some(self.step) {
            return Err(NotesError::new(
                "test_interruption",
                "Simulated process interruption",
            ));
        }
        Ok(())
    }
}

impl NotesVault {
    pub fn apply_sync(
        &self,
        expected_revision: &str,
        desired: &RecordMap,
    ) -> Result<SyncCapture, NotesError> {
        self.apply_inner(expected_revision, desired, None, Run::default())
    }

    pub(crate) fn apply_sync_baseline(
        &self,
        expected_revision: &str,
        desired: &RecordMap,
        baseline: &BaselineUpdate,
    ) -> Result<SyncCapture, NotesError> {
        self.apply_inner(expected_revision, desired, Some(baseline), Run::default())
    }

    #[cfg(test)]
    pub(super) fn apply_sync_inner(
        &self,
        expected_revision: &str,
        desired: &RecordMap,
        run: Run,
    ) -> Result<SyncCapture, NotesError> {
        self.apply_inner(expected_revision, desired, None, run)
    }

    pub(super) fn apply_inner(
        &self,
        expected_revision: &str,
        desired: &RecordMap,
        baseline: Option<&BaselineUpdate>,
        mut run: Run,
    ) -> Result<SyncCapture, NotesError> {
        let current = self.capture_sync()?;
        if current.revision != expected_revision {
            return Err(NotesError::new("sync_local_changed", "Saved Notes changed during synchronization. Read the latest local version before applying."));
        }
        if current.records == *desired {
            if let Some(baseline) = baseline {
                baseline.settle_unchanged(&Storage::open(&self.vaults_dir())?)?;
            }
            return Ok(current);
        }
        let store = Storage::open(&self.vaults_dir())?;
        recover(&store)?;
        let transaction = Uuid::new_v4().to_string();
        let stage = Path::new(JOURNALS).join(&transaction);
        store.write_new(&stage.join("owner"), transaction.as_bytes())?;
        let prepared = prepare(&store, &stage, &transaction, desired, &current.records);
        let mut journal = match prepared {
            Ok(journal) => journal,
            Err(error) => {
                recover(&store)?;
                return Err(error);
            }
        };
        if snapshot::capture(&store)?.revision != current.revision {
            recover(&store)?;
            return Err(NotesError::new(
                "sync_local_changed",
                "Saved Notes changed while synchronization was being prepared",
            ));
        }
        if let Some(update) = baseline {
            journal.baseline = Some(update.stage(&store, &stage.join("baseline.zns"))?);
        }
        let manifest = encode(&journal)?;
        if manifest.len() > crate::notes_sync::MAX_OBJECT_BYTES {
            recover(&store)?;
            return Err(invalid());
        }
        store.write_new(&stage.join("manifest.json"), &manifest)?;
        run.tick()?;
        for plan in &journal.plans {
            install(&store, &stage, &transaction, plan, &mut run)?;
        }
        if let Some(order) = &journal.order {
            order.apply(&store, true)?;
            run.tick()?;
        }
        verify_backups(&store, &stage, &journal)?;
        // Verify the actual saved projection before making the commit durable.
        if snapshot::capture(&store)?.records != *desired {
            return Err(recovery_error());
        }
        store.write_new(&stage.join("committed"), hash(&manifest).as_bytes())?;
        run.tick()?;
        finish(&store, &stage, &journal)?;
        snapshot::capture(&store)
    }
}

fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn prepare(
    store: &Storage,
    stage: &Path,
    transaction: &str,
    desired: &RecordMap,
    current: &RecordMap,
) -> Result<Journal, NotesError> {
    let old_books = records::books(current)?;
    let new_books = records::prepare(store, &stage.join("incoming"), desired, current)?;
    let ids: BTreeSet<String> = old_books.keys().chain(new_books.keys()).cloned().collect();
    if ids.len() > crate::notes_sync::MAX_RECORDS {
        return Err(invalid());
    }
    let mut plans = Vec::new();
    for id in ids {
        let old = old_books.get(&id);
        let new = new_books.get(&id);
        let mut plan = Plan {
            id: id.clone(),
            old_deleted: old.map(|b| b.deleted),
            new_deleted: new.map(|b| b.deleted),
            old_parts: Default::default(),
            new_parts: Default::default(),
            new_full: None,
        };
        if let Some(old) = old {
            let source = records::location(&id, old.deleted);
            if store.exists(&source.join(OWNER))? {
                return Err(recovery_error());
            }
            for (index, part) in PARTS.iter().enumerate() {
                let path = source.join(part);
                if store.exists(&path)? {
                    plan.old_parts[index] = Some(store.tree_hash(&path)?);
                }
            }
        }
        if let Some(new) = new {
            let incoming = stage.join("incoming").join(&id);
            for (index, part) in PARTS.iter().enumerate() {
                plan.new_parts[index] = Some(store.tree_hash(&incoming.join(part))?);
            }
            if old.is_none() {
                let full = stage.join("new").join(&id);
                store.mkdir(full.parent().ok_or_else(invalid)?)?;
                let descriptor = NotebookDescriptor {
                    id: id.clone(),
                    workspace_id: String::new(),
                    title: new.title.clone(),
                    icon: new.icon.clone(),
                    parent_id: new.parent_id.clone(),
                    created_at: new.created_at.clone(),
                    updated_at: new.created_at.clone(),
                    note_count: 0,
                };
                create_astro_vault(&store.root.join(&full), &descriptor)?;
                // Replace scaffold's empty managed parts with validated saved data.
                for part in PARTS {
                    let target = full.join(part);
                    if store.exists(&target)? {
                        remove_entry(store, &target)?;
                    }
                    store.rename(&incoming.join(part), &target)?;
                }
                store.write_new(&full.join(OWNER), transaction.as_bytes())?;
                plan.new_full = Some(store.tree_hash(&full)?);
            }
        }
        // Unchanged notebooks keep their directories and all local side data untouched.
        if plan.old_deleted != plan.new_deleted || plan.old_parts != plan.new_parts {
            plans.push(plan);
        }
    }
    Ok(Journal {
        version: 1,
        transaction: transaction.to_string(),
        plans,
        baseline: None,
        order: order::Change::between(current, desired)?,
    })
}

fn install(
    store: &Storage,
    stage: &Path,
    transaction: &str,
    plan: &Plan,
    run: &mut Run,
) -> Result<(), NotesError> {
    let work = stage.join("work").join(&plan.id);
    if let Some(deleted) = plan.old_deleted {
        let source = records::location(&plan.id, deleted);
        store.write_new(&source.join(OWNER), transaction.as_bytes())?;
        run.tick()?;
        store.rename(&source, &work)?;
        // The move freezes the original namespace. Detect path-based external
        // edits before replacing any of this notebook's managed parts.
        for (index, part) in PARTS.iter().enumerate() {
            let path = work.join(part);
            let actual = if store.exists(&path)? {
                Some(store.tree_hash(&path)?)
            } else {
                None
            };
            if actual != plan.old_parts[index] {
                store.rename(&work, &source)?;
                store.remove_file(&source.join(OWNER))?;
                return Err(NotesError::new(
                    "sync_local_changed",
                    "Saved Notes changed before synchronization could apply",
                ));
            }
        }
        run.tick()?;
        if plan.new_deleted.is_some() {
            for (index, part) in PARTS.iter().enumerate() {
                let target = work.join(part);
                if plan.old_parts[index].is_some() {
                    store.rename(
                        &target,
                        &stage.join("old").join(&plan.id).join(index.to_string()),
                    )?;
                    run.tick()?;
                }
                store.rename(&stage.join("incoming").join(&plan.id).join(part), &target)?;
                run.tick()?;
            }
        }
    } else {
        store.rename(&stage.join("new").join(&plan.id), &work)?;
        run.tick()?;
    }
    if let Some(deleted) = plan.new_deleted {
        store.rename(&work, &records::location(&plan.id, deleted))?;
        run.tick()?;
    }
    Ok(())
}

fn remove_entry(store: &Storage, path: &Path) -> Result<(), NotesError> {
    if store.directory(path).is_ok() {
        store.remove_tree(path)
    } else {
        store.remove_file(path)
    }
}

fn verify_backups(store: &Storage, stage: &Path, journal: &Journal) -> Result<(), NotesError> {
    for plan in &journal.plans {
        if plan.old_deleted.is_none() {
            continue;
        }
        for (index, old) in plan.old_parts.iter().enumerate() {
            if let Some(expected) = old {
                let path = if plan.new_deleted.is_some() {
                    stage.join("old").join(&plan.id).join(index.to_string())
                } else {
                    stage.join("work").join(&plan.id).join(PARTS[index])
                };
                if store.tree_hash(&path)? != *expected {
                    return Err(recovery_error());
                }
            }
        }
    }
    Ok(())
}
