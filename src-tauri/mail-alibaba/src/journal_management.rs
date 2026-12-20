use super::*;
use crate::inbox::management::{uid_set, valid_folder, Action, States};

impl Mailbox<'_> {
    pub fn set_star(
        &mut self,
        adapter: &Alibaba,
        password: &str,
        epoch: u32,
        uid: u32,
        starred: bool,
    ) -> Result<ManagementReceipt<u32>> {
        self.manage(adapter, password, epoch, &[uid], Action::SetStar(starred))
    }

    pub fn set_read(
        &mut self,
        adapter: &Alibaba,
        password: &str,
        epoch: u32,
        uids: &[u32],
        read: bool,
    ) -> Result<ManagementReceipt<u32>> {
        self.manage(adapter, password, epoch, uids, Action::SetRead(read))
    }

    pub fn move_messages(
        &mut self,
        adapter: &Alibaba,
        password: &str,
        epoch: u32,
        uids: &[u32],
        target: &str,
    ) -> Result<ManagementReceipt<u32>> {
        let target = if target.eq_ignore_ascii_case("INBOX") {
            "INBOX"
        } else {
            target
        };
        if !valid_folder(target)
            || target == self.folder
            || (target != "INBOX"
                && !self
                    .cached_folders()?
                    .iter()
                    .any(|folder| folder.id == target && folder.special_use.as_deref() != Some("trash")))
        {
            return Err("mail_invalid_folder");
        }
        self.manage(
            adapter,
            password,
            epoch,
            uids,
            Action::Move {
                target,
                trash: false,
            },
        )
    }

    pub fn trash_messages(
        &mut self,
        adapter: &Alibaba,
        password: &str,
        epoch: u32,
        uids: &[u32],
    ) -> Result<ManagementReceipt<u32>> {
        let folders = self.cached_folders()?;
        let mut targets = folders
            .iter()
            .filter(|folder| folder.special_use.as_deref() == Some("trash"));
        let target = targets
            .next()
            .filter(|folder| folder.id != self.folder && valid_folder(&folder.id))
            .ok_or("mail_trash_unavailable")?;
        if targets.next().is_some() {
            return Err("mail_trash_unavailable");
        }
        self.manage(
            adapter,
            password,
            epoch,
            uids,
            Action::Move {
                target: &target.id,
                trash: true,
            },
        )
    }

    fn manage(
        &mut self,
        adapter: &Alibaba,
        password: &str,
        epoch: u32,
        uids: &[u32],
        action: Action<'_>,
    ) -> Result<ManagementReceipt<u32>> {
        uid_set(epoch, uids)?;
        self.attachment_is_current(epoch)
            .map_err(|_| "mail_inbox_changed")?;
        for uid in uids {
            self.meta(epoch, *uid)?;
        }
        let outcome = adapter.manage(
            (self.address(), password),
            (&self.folder, epoch),
            uids,
            action,
        )?;
        let mut receipt = ManagementReceipt {
            error: outcome.result.err(),
            ..ManagementReceipt::default()
        };
        for uid in uids {
            let state = outcome
                .states
                .iter()
                .find(|(id, _)| id == uid)
                .map(|(_, unread)| *unread);
            match (outcome.attempted, action, state) {
                (_, Action::SetStar(starred), Some(Some(value))) if starred == value => {
                    receipt.completed.push(*uid)
                }
                (false, _, _) => receipt.incomplete.push(*uid),
                (_, Action::SetRead(read), Some(Some(unread))) if read != unread => {
                    receipt.completed.push(*uid)
                }
                (_, Action::Move { .. }, Some(None)) if outcome.write_confirmed => {
                    receipt.completed.push(*uid)
                }
                (_, Action::Move { .. }, Some(None)) | (_, _, None) => receipt.unknown.push(*uid),
                _ => receipt.incomplete.push(*uid),
            }
        }
        if let Err(error) = self.apply_management(epoch, outcome.states, matches!(action, Action::SetStar(_))) {
            receipt.error = Some(error);
        }
        Ok(receipt)
    }

    fn apply_management(&mut self, epoch: u32, states: States, star: bool) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err)?;
        let current: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM alibaba_epoch WHERE scope=?1 AND account=?2 AND folder=?3 AND epoch=?4)
                AND COALESCE((SELECT generation FROM alibaba_cache_generation WHERE scope=?1 AND account=?2),0)=?5",
            params![self.scope, self.account.id, self.folder, epoch, self.generation], |row| row.get(0),
        ).map_err(db_err)?;
        if !current {
            return Err("mail_inbox_changed");
        }
        // Fence off syncs which fetched flags or membership before this write.
        tx.execute(
            "INSERT INTO alibaba_sync_revision VALUES(?,?,?,1)
            ON CONFLICT(scope,account,folder) DO UPDATE SET revision=revision+1",
            params![self.scope, self.account.id, self.folder],
        )
        .map_err(db_err)?;
        for (uid, unread) in states {
            if let Some(unread) = unread {
                tx.execute(
                    "UPDATE alibaba_inbox SET meta=json_set(meta,?7,json(?6))
                    WHERE scope=?1 AND account=?2 AND folder=?3 AND epoch=?4 AND uid=?5",
                    params![
                        self.scope,
                        self.account.id,
                        self.folder,
                        epoch,
                        uid,
                        unread.to_string(),
                        if star { "$.starred" } else { "$.unread" }
                    ],
                )
                .map_err(db_err)?;
            } else {
                tx.execute("DELETE FROM alibaba_inbox WHERE scope=? AND account=? AND folder=? AND epoch=? AND uid=?",
                    params![self.scope, self.account.id, self.folder, epoch, uid]).map_err(db_err)?;
            }
        }
        tx.commit().map_err(db_err)
    }

    pub fn forward_draft(&mut self, id: &str, epoch: u32, uid: u32) -> Result<serde_json::Value> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(db_err)?;
        let (meta, body): (String, Option<String>) = tx.query_row(
            "SELECT meta,body FROM alibaba_inbox WHERE scope=? AND account=? AND folder=? AND epoch=? AND uid=?",
            params![self.scope, self.account.id, self.folder, epoch, uid], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(db_err)?.ok_or("mail_cache_empty")?;
        let original: Summary = serde_json::from_str(&meta).map_err(|_| "mail_storage")?;
        let sender = original
            .sender_name
            .map(|name| format!("{name} <{}>", original.sender))
            .unwrap_or(original.sender);
        let date = original.sent_at_ms.map(imap_date).unwrap_or_default();
        let draft = save_forward_draft(
            &tx,
            (&self.scope, &self.account.id),
            id,
            (
                &sender,
                &date,
                &original.subject,
                body.as_deref().unwrap_or_default(),
            ),
        )?;
        tx.commit().map_err(db_err)?;
        Ok(draft)
    }
}

fn imap_date(milliseconds: i64) -> String {
    mail_parser::DateTime::from_timestamp(milliseconds.div_euclid(1000)).to_rfc3339()
}
