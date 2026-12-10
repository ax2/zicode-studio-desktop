use super::*;

const ATTACHMENT: &str = r#"{"id":0,"name":"invoice.pdf","size":120}"#;

#[test]
fn attachment_badges_join_only_cached_provider_identity_after_reopening() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("mail.sqlite3");
    let mut db = open_mail(&path).unwrap();
    studio_alibaba_mail::initialize_cache(&mut db).unwrap();
    db.execute_batch(
        "CREATE TABLE gmail_cache(workspace TEXT NOT NULL, account TEXT NOT NULL,kind TEXT NOT NULL,
           cache_key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(workspace,account,kind,cache_key));
         INSERT INTO accounts VALUES
           ('current','gmail-a','gmail','a@example.test'),('current','gmail-b','gmail','b@example.test'),
           ('current','ali-a','alibaba','c@example.test'),('current','ali-b','alibaba','d@example.test'),
           ('other','gmail-b','gmail','other@example.test');
         INSERT INTO alibaba_epoch(scope,account,folder,epoch) VALUES
           ('current','ali-a','Archive',9),('current','ali-a','INBOX',9),
           ('current','ali-b','Archive',9);",
    )
    .unwrap();
    let attachment: Value = serde_json::from_str(ATTACHMENT).unwrap();
    for (scope, account, id, value) in [
        (
            "current",
            "gmail-a",
            "42",
            json!({"id":"42","subject":"body terms differ","attachments":[attachment.clone()]}),
        ),
        (
            "current",
            "gmail-b",
            "miskey",
            json!({"id":"different","attachments":[attachment.clone()]}),
        ),
        (
            "current",
            "gmail-b",
            "old",
            json!({"id":"old","attachments":[{"name":"legacy without actual descriptor"},47]}),
        ),
        (
            "other",
            "gmail-b",
            "42",
            json!({"id":"42","attachments":[attachment]}),
        ),
    ] {
        db.execute(
            "INSERT INTO gmail_cache VALUES (?,?,'body',?,?)",
            params![scope, account, id, value.to_string()],
        )
        .unwrap();
    }
    for (account, ids) in [
        ("gmail-a", &["42"][..]),
        ("gmail-b", &["42", "miskey", "old"]),
    ] {
        let items: Vec<_> = ids
            .iter()
            .map(|id| json!({"id":id,"subject":"Invoice synthetic"}))
            .collect();
        db.execute(
            "INSERT INTO gmail_cache VALUES ('current',?,'page','label:Label_1:20:',?)",
            params![account, json!({"items":items}).to_string()],
        )
        .unwrap();
    }
    for (account, folder, epoch, id) in [
        ("ali-a", "Archive", 9, 42),
        ("ali-a", "INBOX", 9, 42),
        ("ali-b", "Archive", 4, 42),
        ("ali-b", "Archive", 9, 42),
    ] {
        db.execute(
            "INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta,body)
                VALUES ('current',?,?,?,?,?, 'saved body')",
            params![
                account,
                folder,
                epoch,
                id,
                r#"{"subject":"Invoice synthetic"}"#
            ],
        )
        .unwrap();
    }
    for (account, folder, epoch) in [("ali-a", "Archive", 9), ("ali-b", "Archive", 4)] {
        db.execute(
            "INSERT INTO alibaba_attachments VALUES ('current',?,?,?,42,?)",
            params![account, folder, epoch, format!("[false,[{ATTACHMENT}]]")],
        )
        .unwrap();
    }
    drop(db);

    let mut reopened = open_mail(&path).unwrap();
    let result = search_cache(&mut reopened, "current", None, None, "invoice", 0).unwrap();
    let rows = result["items"].as_array().unwrap();
    assert_eq!(rows.len(), 7);
    assert_eq!(
        rows.iter()
            .filter(|row| row["hasAttachment"] == true)
            .count(),
        2
    );
    assert_eq!(rows[0]["hasAttachment"], true);
    assert!(rows.iter().any(|row| row["account"] == "ali-a"
        && row["folder"] == "Archive"
        && row["epoch"] == 9
        && row["hasAttachment"] == true));
    for row in rows.iter().filter(|row| {
        row["account"] == "gmail-b" || row["account"] == "ali-b" || row["folder"] == "INBOX"
    }) {
        assert!(row.get("hasAttachment").is_none(), "{row}");
    }

    let labeled = search_cache(
        &mut reopened,
        "current",
        Some("gmail-a"),
        Some("Label_1"),
        "invoice",
        0,
    )
    .unwrap();
    assert_eq!(labeled["items"].as_array().unwrap().len(), 1);
    assert_eq!(labeled["items"][0]["hasAttachment"], true);
    let second = search_cache(&mut reopened, "current", None, None, "invoice", 1).unwrap();
    assert_eq!(second["items"], json!(&rows[1..]));
}
