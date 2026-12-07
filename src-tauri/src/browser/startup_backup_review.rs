use crate::browser_store::startup_portability::Preview;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

#[derive(Default)]
pub(super) struct Reviews(HashMap<String, (String, Instant, Preview)>);
impl Reviews {
    pub(super) fn insert(&mut self, owner: String, preview: Preview) -> Value {
        self.0
            .retain(|_, (_, time, _)| time.elapsed() < Duration::from_secs(300));
        let id = uuid::Uuid::new_v4().to_string();
        let result = json!({"reviewId":id,"preview":preview});
        self.0.insert(owner, (id, Instant::now(), preview));
        result
    }
    pub(super) fn take(
        &mut self,
        owner: &str,
        id: &str,
        confirmed: bool,
    ) -> Result<Preview, String> {
        if !confirmed {
            return Err("Confirm the startup settings preview before restoring".into());
        }
        let valid = self.0.get(owner).is_some_and(|(stored, time, _)| {
            stored == id && time.elapsed() < Duration::from_secs(300)
        });
        if !valid {
            return Err("Choose the backup again to review it".into());
        }
        self.0
            .remove(owner)
            .map(|(_, _, preview)| preview)
            .ok_or_else(|| "Choose the backup again to review it".into())
    }
    pub(super) fn cancel(&mut self, owner: &str, id: &str) {
        if self.0.get(owner).is_some_and(|(stored, _, _)| stored == id) {
            self.0.remove(owner);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_store::Store;
    #[test]
    fn requires_owner_confirmation_and_single_use_and_honors_cancel() {
        let store = Store::memory().unwrap();
        let make = || {
            store
                .preview_startup_backup(r#"{"schemaVersion":1,"startupMode":"workspace"}"#)
                .unwrap()
        };
        let mut reviews = Reviews::default();
        let review = reviews.insert("one".into(), make());
        let id = review["reviewId"].as_str().unwrap();
        assert!(reviews.take("one", id, false).is_err());
        assert!(reviews.take("other", id, true).is_err());
        assert!(reviews.take("one", "wrong", true).is_err());
        assert!(reviews.take("one", id, true).is_ok());
        assert!(reviews.take("one", id, true).is_err());
        let review = reviews.insert("one".into(), make());
        let id = review["reviewId"].as_str().unwrap();
        reviews.cancel("other", id);
        reviews.cancel("one", id);
        assert!(reviews.take("one", id, true).is_err());
        let review = reviews.insert("one".into(), make());
        let id = review["reviewId"].as_str().unwrap();
        reviews.0.get_mut("one").unwrap().1 = Instant::now() - Duration::from_secs(301);
        assert!(reviews.take("one", id, true).is_err());
    }
}
