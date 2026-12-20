use super::*;
use std::collections::HashSet;

#[derive(Clone, Copy)]
pub(crate) enum Action<'a> {
    SetRead(bool),
    SetStar(bool),
    Move { target: &'a str, trash: bool },
}

pub(crate) fn uid_set(epoch: u32, uids: &[u32]) -> Result<String> {
    if epoch == 0
        || uids.is_empty()
        || uids.len() > 50
        || uids.contains(&0)
        || uids.iter().collect::<HashSet<_>>().len() != uids.len()
    {
        return Err("mail_invalid_uid");
    }
    Ok(uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(","))
}

pub(crate) fn valid_folder(folder: &str) -> bool {
    !folder.is_empty() && folder.len() <= 1024 && !folder.chars().any(char::is_control)
}

// A missing UID is confirmed absent; Some(value) is the observed FLAGGED state for SetStar or UNSEEN otherwise.
pub(crate) type States = Vec<(u32, Option<bool>)>;
pub(crate) struct Outcome {
    pub result: Result<()>,
    pub states: States,
    pub attempted: bool,
    pub write_confirmed: bool,
}

impl Alibaba {
    pub(crate) fn manage(
        &self,
        credentials: (&str, &str),
        source: (&str, u32),
        uids: &[u32],
        action: Action<'_>,
    ) -> Result<Outcome> {
        let (folder, epoch) = source;
        let ids = uid_set(epoch, uids)?;
        let mut session = self.login(credentials.0, credentials.1, 2 * 1024 * 1024)?;
        if let Action::Move { target, trash } = action {
            let caps = session.capabilities().map_err(|_| "mail_protocol")?;
            if !caps.has_str("MOVE") {
                return Err("mail_move_unsupported");
            }
            if trash {
                let folders = Self::list_folders(&mut session, caps.has_str("SPECIAL-USE"))?;
                let mut declared = folders
                    .iter()
                    .filter(|folder| folder.special_use.as_deref() == Some("trash"));
                if declared.next().is_none_or(|folder| folder.id != target)
                    || declared.next().is_some()
                {
                    return Err("mail_trash_unavailable");
                }
            }
        }
        let selected = session
            .select(folder)
            .map_err(|_| "mail_inbox_unavailable")?;
        if selected.uid_validity != Some(epoch) {
            return Err("mail_inbox_changed");
        }
        let search = format!("UID {ids}");
        let present = session
            .uid_search(&search)
            .map_err(|_| "mail_list_failed")?;
        if uids.iter().any(|uid| !present.contains(uid)) {
            let states = uids
                .iter()
                .filter(|uid| !present.contains(uid))
                .map(|uid| (*uid, None))
                .collect();
            return Ok(Outcome {
                result: Err("mail_inbox_changed"),
                states,
                attempted: false,
                write_confirmed: false,
            });
        }
        let flag = if matches!(action, Action::SetStar(_)) { "FLAGGED" } else { "UNSEEN" };
        if let Action::SetStar(wanted) = action {
            let flagged = session.uid_search(format!("{search} FLAGGED")).map_err(|_| "mail_list_failed")?;
            if uids.iter().all(|uid| flagged.contains(uid) == wanted) {
                let _ = session.logout();
                return Ok(Outcome {
                    result: Ok(()),
                    states: uids.iter().map(|uid| (*uid, Some(wanted))).collect(),
                    attempted: false,
                    write_confirmed: false,
                });
            }
        }
        let result = match action {
            Action::SetStar(starred) => session
                .uid_store(&ids, if starred { "+FLAGS.SILENT (\\Flagged)" } else { "-FLAGS.SILENT (\\Flagged)" })
                .map(|_| ())
                .map_err(|_| "mail_management_failed"),
            Action::SetRead(read) => session
                .uid_store(
                    &ids,
                    if read {
                        "+FLAGS.SILENT (\\Seen)"
                    } else {
                        "-FLAGS.SILENT (\\Seen)"
                    },
                )
                .map(|_| ())
                .map_err(|_| "mail_management_failed"),
            Action::Move { target, .. } => session
                .uid_mv(&ids, target)
                .map_err(|_| "mail_move_uncertain"),
        };
        // Read exact UIDs even if a write may have partially completed. Do not
        // run any compensating writes or retry commands after uncertain results.
        let observed = session.uid_search(&search).and_then(|present| {
            session
                .uid_search(format!("{search} {flag}"))
                .map(|unread| (present, unread))
        });
        let _ = session.logout();
        match observed {
            Ok((present, unread)) => {
                let states = uids
                    .iter()
                    .map(|uid| (*uid, present.contains(uid).then(|| unread.contains(uid))))
                    .collect::<Vec<_>>();
                let consistent = states.iter().all(|(_, unread)| match action {
                    Action::SetStar(starred) => *unread == Some(starred),
                    Action::SetRead(read) => *unread == Some(!read),
                    Action::Move { .. } => unread.is_none(),
                });
                Ok(Outcome {
                    result: result.and(if consistent {
                        Ok(())
                    } else {
                        Err("mail_inbox_changed")
                    }),
                    states,
                    attempted: true,
                    write_confirmed: result.is_ok(),
                })
            }
            Err(_) => Ok(Outcome {
                result: Err(result.err().unwrap_or("mail_management_failed")),
                states: Vec::new(),
                attempted: true,
                write_confirmed: result.is_ok(),
            }),
        }
    }
}
