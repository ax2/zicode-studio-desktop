use super::Result;
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub fn save_forward_draft(
    db: &Connection,
    (scope, account): (&str, &str),
    id: &str,
    (sender, date, original_subject, text): (&str, &str, &str, &str),
) -> Result<Value> {
    let clean = |s: &str, limit: usize| {
        let sanitized: String = s
            .chars()
            .filter(|c| !c.is_control() || c.is_whitespace())
            .collect();
        let mut header = sanitized.split_whitespace().collect::<Vec<_>>().join(" ");
        header.truncate(header.floor_char_boundary(limit));
        header
    };
    let original_subject = clean(original_subject, 998);
    let mut subject = if original_subject
        .get(..4)
        .is_some_and(|s| s.eq_ignore_ascii_case("Fwd:"))
    {
        original_subject.clone()
    } else {
        format!("Fwd: {original_subject}")
    };
    subject.truncate(subject.floor_char_boundary(998));
    let mut body = format!(
        "\n\n---------- Forwarded message ----------\nFrom: {}\nDate: {}\nSubject: {}\n\n",
        clean(sender, 4096),
        clean(date, 128),
        original_subject,
    );
    let normal = text.replace("\r\n", "\n").replace('\r', "\n");
    for line in normal.split('\n') {
        let available = 1_048_576_usize.saturating_sub(body.len() + 3);
        if available == 0 {
            break;
        }
        body.push_str("> ");
        body.push_str(&line[..line.floor_char_boundary(available)]);
        body.push('\n');
        if line.len() > available {
            break;
        }
    }
    let inserted = db
        .execute(
            "INSERT INTO drafts(scope,account,id,revision,recipient,subject,body)
         SELECT ?1,?2,?3,1,'',?4,?5 WHERE EXISTS (SELECT 1 FROM accounts WHERE scope=?1 AND id=?2)",
            params![scope, account, id, subject, body],
        )
        .map_err(|_| "mail_storage")?;
    if inserted != 1 {
        return Err("mail_account_not_found");
    }
    Ok(json!({"id":id,"revision":1,"recipient":"","subject":subject,"body":body}))
}
