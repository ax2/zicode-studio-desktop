use super::*;

#[test]
fn removes_an_account_before_any_provider_cache_exists() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("mail.sqlite3");
    let added = operate(
        &file,
        "workspace",
        Request::Add {
            provider: "gmail".into(),
            address: "first@example.test".into(),
        },
    )
    .unwrap();
    let account = added["id"].as_str().unwrap().to_owned();
    operate(
        &file,
        "workspace",
        Request::RemoveAccount {
            account,
            confirm_drafts: false,
        },
    )
    .unwrap();
    assert_eq!(
        operate(&file, "workspace", Request::Accounts).unwrap(),
        json!([])
    );
}

#[test]
fn account_profiles_migrate_and_removal_isolates_drafts_and_provider_caches() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("mail.sqlite3");
    // Start with the accounts table and rows already present in an older profile.
    let legacy = Connection::open(&file).unwrap();
    legacy.execute_batch(
        "CREATE TABLE accounts(scope TEXT NOT NULL,id TEXT NOT NULL,provider TEXT NOT NULL,address TEXT NOT NULL,
          PRIMARY KEY(scope,id),UNIQUE(scope,provider,address));
         INSERT INTO accounts VALUES ('main','first','gmail','shared@example.test'),
           ('main','second','gmail','second@example.test'),('main','ali','alibaba','shared@example.test'),
           ('other','first','gmail','private@example.test');",
    ).unwrap();
    drop(legacy);
    let request = |scope: &str, payload: Value| {
        operate(&file, scope, serde_json::from_value(payload).unwrap())
    };
    let list = |scope| request(scope, json!({"kind":"accounts"})).unwrap();
    assert!(list("main")
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["displayName"] == ""
            && row["isDefault"] == false
            && row["draftCount"] == 0));
    for invalid in ["bad\nname".to_owned(), "界".repeat(121)] {
        assert_eq!(
            request(
                "main",
                json!({"kind":"updateAccount","account":"first","displayName":invalid})
            ),
            Err("mail_invalid".into())
        );
    }
    request(
        "main",
        json!({"kind":"updateAccount","account":"first","displayName":"  工作邮箱  "}),
    )
    .unwrap();
    for (scope, id) in [("other", "first"), ("main", "first"), ("main", "second")] {
        request(scope, json!({"kind":"setDefaultAccount","account":id})).unwrap();
    }
    assert_eq!(
        request(
            "main",
            json!({"kind":"setDefaultAccount","account":"missing"})
        ),
        Err("mail_account_not_found".into())
    );

    let mut db = open_mail(&file).unwrap();
    studio_alibaba_mail::Mailbox::open(&mut db, "main", "ali").unwrap();
    db.execute_batch(
        "CREATE TABLE gmail_cache(workspace TEXT NOT NULL, account TEXT NOT NULL, kind TEXT NOT NULL,
            cache_key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(workspace,account,kind,cache_key));
         CREATE TABLE gmail_cache_generation(workspace TEXT, account TEXT, generation INTEGER,
            PRIMARY KEY(workspace,account));
         CREATE TABLE gmail_delivery(workspace TEXT, account TEXT, draft TEXT, revision INTEGER, status TEXT,
            PRIMARY KEY(workspace,account,draft,revision));
         CREATE TABLE alibaba_outbox(scope TEXT, account TEXT, value TEXT);
         INSERT INTO drafts SELECT scope,id,'same-draft',1,'',address,'' FROM accounts;
         INSERT INTO drafts VALUES ('main','first','sent-copy',1,'','Gmail sent copy',''),
            ('main','ali','sent-copy',1,'','Alibaba sent copy','');
         INSERT INTO gmail_delivery VALUES ('main','first','sent-copy',1,'accepted'),
            ('main','second','same-draft',0,'accepted');
         INSERT INTO alibaba_send VALUES ('main','ali','sent-copy',1,'accepted');
         INSERT INTO draft_attachments SELECT scope,id,'same-draft','same-file','file',x'01' FROM accounts;
         INSERT INTO gmail_reply SELECT scope,id,'same-draft','{}' FROM accounts;
         INSERT INTO mail_directory_preferences(scope,account,current) SELECT scope,id,'Archive' FROM accounts;
         INSERT INTO gmail_cache SELECT scope,id,'body','same-message',address FROM accounts;
         INSERT INTO gmail_cache_generation SELECT scope,id,5 FROM accounts;
         INSERT INTO alibaba_inbox SELECT scope,id,'Archive',7,42,'{}',address FROM accounts;
         INSERT INTO alibaba_epoch SELECT scope,id,'Archive',7 FROM accounts;
         INSERT INTO alibaba_folders SELECT scope,id,'[]' FROM accounts;
         INSERT INTO alibaba_outbox SELECT scope,id,address FROM accounts;",
    ).unwrap();
    drop(db);

    let before = list("main");
    let rows = before.as_array().unwrap();
    assert_eq!(
        rows.iter().find(|row| row["id"] == "first").unwrap()["displayName"],
        "工作邮箱"
    );
    assert_eq!(
        rows.iter().filter(|row| row["isDefault"] == true).count(),
        1
    );
    assert_eq!(
        rows.iter().find(|row| row["isDefault"] == true).unwrap()["id"],
        "second"
    );
    assert!(rows.iter().all(|row| row["draftCount"] == 1));
    let other = list("other");
    assert_eq!(other[0]["isDefault"], true);
    let remove = |confirm| {
        request(
            "main",
            json!({"kind":"removeAccount","account":"first","confirmDrafts":confirm}),
        )
    };
    assert_eq!(remove(false), Err("mail_account_has_drafts".into()));
    assert_eq!(list("main"), before);
    remove(true).unwrap();
    assert_eq!(
        list("main"),
        json!(rows
            .iter()
            .filter(|row| row["id"] != "first")
            .collect::<Vec<_>>())
    );
    assert_eq!(list("other"), other);

    let readback = open_mail(&file).unwrap();
    for (table, workspace) in [
        ("drafts", "scope"),
        ("draft_attachments", "scope"),
        ("gmail_reply", "workspace"),
        ("mail_directory_preferences", "scope"),
        ("gmail_cache", "workspace"),
        ("alibaba_inbox", "scope"),
        ("alibaba_epoch", "scope"),
        ("alibaba_folders", "scope"),
        ("alibaba_outbox", "scope"),
    ] {
        let mut statement = readback
            .prepare(&format!(
                "SELECT DISTINCT {workspace},account FROM {table} ORDER BY {workspace},account"
            ))
            .unwrap();
        let retained = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<Vec<(String, String)>>>()
            .unwrap();
        assert_eq!(
            retained,
            [
                ("main".to_owned(), "ali".to_owned()),
                ("main".to_owned(), "second".to_owned()),
                ("other".to_owned(), "first".to_owned())
            ],
            "{table}"
        );
    }
    assert_eq!(
        readback.query_row("SELECT generation FROM gmail_cache_generation WHERE workspace='main' AND account='first'", [], |row| row.get::<_, i64>(0)).unwrap(),
        i64::MIN
    );
    assert_eq!(
        readback.query_row("SELECT value FROM gmail_cache WHERE workspace='other' AND account='first' AND cache_key='same-message'", [], |row| row.get::<_, String>(0)).unwrap(),
        "private@example.test"
    );
}
