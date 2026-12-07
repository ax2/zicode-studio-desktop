use std::{
    collections::{hash_map::Entry, HashMap},
    time::{Duration, Instant},
};
use uuid::Uuid;

const PREPARATION_LIFETIME: Duration = Duration::from_secs(60);

struct Preparation {
    owner: String,
    sequence: u64,
    expires: Instant,
}

#[derive(Default)]
pub(super) struct SignIns {
    pending: HashMap<Uuid, Preparation>,
    active: Option<(Uuid, String)>,
    next_sequence: u64,
    last_started: u64,
}

impl SignIns {
    pub(super) fn prepare(&mut self, owner: &str) -> Result<Uuid, &'static str> {
        let now = Instant::now();
        self.pending.retain(|_, attempt| attempt.expires > now);
        if self.pending.len() >= 16 {
            return Err("gmail_unavailable");
        }
        self.next_sequence = self
            .next_sequence
            .checked_add(1)
            .ok_or("gmail_unavailable")?;
        let id = Uuid::new_v4();
        self.pending.insert(
            id,
            Preparation {
                owner: owner.to_owned(),
                sequence: self.next_sequence,
                expires: now + PREPARATION_LIFETIME,
            },
        );
        Ok(id)
    }

    pub(super) fn start(&mut self, owner: &str, id: Uuid) -> Result<(), &'static str> {
        let Entry::Occupied(entry) = self.pending.entry(id) else {
            return Err("gmail_cancelled");
        };
        if entry.get().owner != owner {
            return Err("gmail_cancelled");
        }
        let attempt = entry.remove();
        if attempt.expires <= Instant::now() || attempt.sequence <= self.last_started {
            return Err("gmail_cancelled");
        }
        self.last_started = attempt.sequence;
        self.active = Some((id, attempt.owner));
        Ok(())
    }

    pub(super) fn cancel(&mut self, owner: &str, id: Uuid) -> bool {
        if self
            .pending
            .get(&id)
            .is_some_and(|attempt| attempt.owner == owner)
        {
            self.pending.remove(&id);
        }
        if self
            .active
            .as_ref()
            .is_some_and(|(active, window)| *active == id && window == owner)
        {
            self.active = None;
            return true;
        }
        false
    }

    pub(super) fn finish(&mut self, id: Uuid) {
        if self
            .active
            .as_ref()
            .is_some_and(|(active, _)| *active == id)
        {
            self.active = None;
        }
    }

    pub(super) fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub(super) fn clear(&mut self) {
        self.pending.clear();
        self.active = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_cancel_and_finish_leave_the_new_attempt_active() {
        let mut sign_ins = SignIns::default();
        let old = sign_ins.prepare("window").unwrap();
        sign_ins.start("window", old).unwrap();
        let new = sign_ins.prepare("window").unwrap();
        sign_ins.start("window", new).unwrap();
        assert!(!sign_ins.cancel("window", old));
        sign_ins.finish(old);
        assert!(sign_ins.is_active());
        assert!(sign_ins.cancel("window", new));
        assert!(!sign_ins.is_active());
    }

    #[test]
    fn a_cancelled_or_older_preparation_cannot_start_late() {
        let mut sign_ins = SignIns::default();
        let cancelled = sign_ins.prepare("window").unwrap();
        assert!(!sign_ins.cancel("window", cancelled));
        assert_eq!(sign_ins.start("window", cancelled), Err("gmail_cancelled"));
        let old = sign_ins.prepare("window").unwrap();
        let new = sign_ins.prepare("window").unwrap();
        sign_ins.start("window", new).unwrap();
        assert_eq!(sign_ins.start("window", old), Err("gmail_cancelled"));
        assert!(sign_ins.cancel("window", new));
    }

    #[test]
    fn reservations_are_one_use_and_bound_to_the_issuing_window() {
        let mut sign_ins = SignIns::default();
        let id = sign_ins.prepare("first").unwrap();
        assert_eq!(sign_ins.start("second", id), Err("gmail_cancelled"));
        assert!(!sign_ins.cancel("second", id));
        sign_ins.start("first", id).unwrap();
        assert_eq!(sign_ins.start("first", id), Err("gmail_cancelled"));
        assert!(!sign_ins.cancel("second", id));
        assert!(sign_ins.cancel("first", id));
        let pending = sign_ins.prepare("first").unwrap();
        sign_ins.clear();
        assert_eq!(sign_ins.start("first", pending), Err("gmail_cancelled"));
    }
}
