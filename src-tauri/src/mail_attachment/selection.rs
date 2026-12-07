use serde_json::{json, Value};
use sha2::{Digest, Sha256};

fn token(scope: &Value, item: &Value) -> String {
    format!(
        "{:x}",
        Sha256::digest(json!([scope, item]).to_string().as_bytes())
    )
}

/// Bind each download control to its original account, message and cached part.
pub(crate) fn expose(mut body: Value, scope: &Value) -> Value {
    if let Some(items) = body.get_mut("attachments").and_then(Value::as_array_mut) {
        for item in items {
            let selection = token(scope, item);
            if let Some(fields) = item.as_object_mut() {
                fields.remove("source");
                fields.insert("selection".into(), Value::String(selection));
            }
        }
    }
    body
}

pub(crate) fn check(scope: &Value, item: &Value, selected: &str) -> Result<(), &'static str> {
    if selected != token(scope, item) {
        return Err("mail_attachment_changed");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_same_slot_replacement_and_cross_account_selection() {
        let account = json!(["gmail", "workspace", "account-a", "42", 0]);
        let other = json!(["gmail", "workspace", "account-b", "42", 0]);
        let item = json!({"id":0,"name":"proof.bin","size":4,"source":"remote-part-a"});
        let body = expose(json!({"attachments":[item]}), &account);
        let selection = body["attachments"][0]["selection"].as_str().unwrap();
        assert!(body["attachments"][0].get("source").is_none());
        assert_eq!(check(&account, &item, selection), Ok(()));
        assert_eq!(
            check(&other, &item, selection),
            Err("mail_attachment_changed")
        );
        let mut replacement = item.clone();
        replacement["source"] = json!("remote-part-b");
        assert_eq!(
            check(&account, &replacement, selection),
            Err("mail_attachment_changed")
        );
    }
}
