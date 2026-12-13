//! Roll back interrupted installs or finish committed journals before opening a vault.
use super::{
    decode, hash, records, recovery_error, remove_entry, Journal, NotesError, Storage, ARCHIVES,
    JOURNALS, MAX_NOTEBOOKS, OWNER, PARTS,
};
use std::{collections::BTreeSet, path::Path};

fn owned(store: &Storage, path: &Path, transaction: &str) -> Result<bool, NotesError> {
    if !store.exists(path)? {
        return Ok(false);
    }
    store.directory(path)?;
    let marker = path.join(OWNER);
    if !store.exists(&marker)? {
        return Ok(false);
    }
    if store.read(&marker, 36)? != transaction.as_bytes() {
        return Err(recovery_error());
    }
    Ok(true)
}

fn rollback(store: &Storage, stage: &Path, journal: &Journal) -> Result<(), NotesError> {
    if let Some(order) = &journal.order {
        order.apply(store, false)?;
    }
    for plan in journal.plans.iter().rev() {
        let work = stage.join("work").join(&plan.id);
        if !owned(store, &work, &journal.transaction)? {
            let mut found = None;
            for deleted in [plan.new_deleted, plan.old_deleted].into_iter().flatten() {
                let candidate = records::location(&plan.id, deleted);
                if owned(store, &candidate, &journal.transaction)? {
                    found = Some(candidate);
                    break;
                }
            }
            if let Some(source) = found {
                store.rename(&source, &work)?;
            } else {
                if store.exists(&work)? || store.exists(&stage.join("old").join(&plan.id))? {
                    return Err(recovery_error());
                }
                continue;
            }
        }
        if plan.old_deleted.is_none() {
            if store.tree_hash(&work)? != *plan.new_full.as_ref().ok_or_else(recovery_error)? {
                return Err(recovery_error());
            }
            store.remove_tree(&work)?;
            continue;
        }
        if plan.new_deleted.is_some() {
            for (index, part) in PARTS.iter().enumerate().rev() {
                let target = work.join(part);
                let backup = stage.join("old").join(&plan.id).join(index.to_string());
                if store.exists(&backup)? {
                    if Some(store.tree_hash(&backup)?) != plan.old_parts[index] {
                        return Err(recovery_error());
                    }
                    if store.exists(&target)? {
                        if Some(store.tree_hash(&target)?) != plan.new_parts[index] {
                            return Err(recovery_error());
                        }
                        remove_entry(store, &target)?;
                    }
                    store.rename(&backup, &target)?;
                } else if let Some(old_hash) = &plan.old_parts[index] {
                    if !store.exists(&target)? || store.tree_hash(&target)? != *old_hash {
                        return Err(recovery_error());
                    }
                } else if store.exists(&target)? {
                    if Some(store.tree_hash(&target)?) != plan.new_parts[index] {
                        return Err(recovery_error());
                    }
                    remove_entry(store, &target)?;
                }
            }
        }
        let destination = records::location(&plan.id, plan.old_deleted.ok_or_else(recovery_error)?);
        store.rename(&work, &destination)?;
        store.remove_file(&destination.join(OWNER))?;
    }
    Ok(())
}

pub(super) fn finish(store: &Storage, stage: &Path, journal: &Journal) -> Result<(), NotesError> {
    for plan in &journal.plans {
        let destination = if let Some(deleted) = plan.new_deleted {
            records::location(&plan.id, deleted)
        } else {
            let archive = Path::new(ARCHIVES).join(&journal.transaction);
            if !store.exists(&archive.join("owner"))? {
                store.write_new(&archive.join("owner"), journal.transaction.as_bytes())?;
            }
            if store.read(&archive.join("owner"), 36)? != journal.transaction.as_bytes() {
                return Err(recovery_error());
            }
            let destination = archive.join(&plan.id);
            let work = stage.join("work").join(&plan.id);
            if store.exists(&work)? {
                if !owned(store, &work, &journal.transaction)? {
                    return Err(recovery_error());
                }
                store.rename(&work, &destination)?;
            }
            destination
        };
        if !store.exists(&destination)? {
            return Err(recovery_error());
        }
        let marker = destination.join(OWNER);
        if store.exists(&marker)? {
            if !owned(store, &destination, &journal.transaction)? {
                return Err(recovery_error());
            }
            store.remove_file(&marker)?;
        }
    }
    // No notebook directory (including unmanaged files/links) may remain in the journal.
    let work = stage.join("work");
    if store.exists(&work)? && !store.list(&work)?.is_empty() {
        return Err(recovery_error());
    }
    if let Some(baseline) = &journal.baseline {
        baseline.promote(store, &stage.join("baseline.zns"))?;
    }
    retire(store, stage, &journal.transaction)
}

pub(in crate::notes_vault::sync) fn recover(store: &Storage) -> Result<(), NotesError> {
    let root = Path::new(JOURNALS);
    if !store.exists(root)? {
        return Ok(());
    }
    let stages = store.list(root)?;
    if stages.len() > MAX_NOTEBOOKS {
        return Err(recovery_error());
    }
    for transaction in stages {
        records::canonical_id(&transaction)?;
        let stage = root.join(&transaction);
        if store.read(&stage.join("owner"), 36).ok().as_deref() != Some(transaction.as_bytes()) {
            // Preparation cannot touch live notebooks until the owner and
            // manifest are durable. Preserve an interrupted preparation.
            if !store.exists(&stage.join("manifest.json"))?
                && !store.exists(&stage.join("work"))?
                && !store.exists(&stage.join("old"))?
            {
                store.rename(
                    &stage,
                    &Path::new(ARCHIVES).join(format!("prepared-{transaction}")),
                )?;
                continue;
            }
            return Err(recovery_error());
        }
        if !store.exists(&stage.join("manifest.json"))? {
            if store.exists(&stage.join("work"))? && !store.list(&stage.join("work"))?.is_empty() {
                return Err(recovery_error());
            }
            if store.exists(&stage.join("old"))? {
                return Err(recovery_error());
            }
            retire(store, &stage, &transaction)?;
            continue;
        }
        let bytes = store.read(
            &stage.join("manifest.json"),
            crate::notes_sync::MAX_OBJECT_BYTES,
        )?;
        let journal: Journal = decode(&bytes)?;
        if journal.version != 1
            || journal.transaction != transaction
            || journal.plans.len() > crate::notes_sync::MAX_RECORDS
        {
            return Err(recovery_error());
        }
        let mut ids = BTreeSet::new();
        for plan in &journal.plans {
            records::canonical_id(&plan.id)?;
            if !ids.insert(&plan.id) || (plan.old_deleted.is_none() && plan.new_deleted.is_none()) {
                return Err(recovery_error());
            }
            for digest in plan
                .old_parts
                .iter()
                .chain(&plan.new_parts)
                .chain(std::iter::once(&plan.new_full))
                .flatten()
            {
                if digest.len() != 64
                    || !digest
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                {
                    return Err(recovery_error());
                }
            }
            if plan.new_deleted.is_some() && plan.new_parts.iter().any(Option::is_none)
                || (plan.old_deleted.is_none() && plan.new_full.is_none())
            {
                return Err(recovery_error());
            }
        }
        if store.exists(&stage.join("committed"))? {
            if store.read(&stage.join("committed"), 64)? != hash(&bytes).as_bytes() {
                return Err(recovery_error());
            }
            finish(store, &stage, &journal)?;
        } else {
            rollback(store, &stage, &journal)?;
            retire(store, &stage, &transaction)?;
        }
    }
    Ok(())
}

fn retire(store: &Storage, stage: &Path, transaction: &str) -> Result<(), NotesError> {
    let discarded = Path::new(".sync-discarded").join(transaction);
    store.rename(stage, &discarded)?;
    store.remove_tree(&discarded).map_err(|_| {
        NotesError::new(
            "sync_cleanup_pending",
            "Saved Notes are consistent; cleanup of temporary synchronization files is pending",
        )
    })
}
