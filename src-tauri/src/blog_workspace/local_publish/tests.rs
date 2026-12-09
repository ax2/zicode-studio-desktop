use super::*;
use std::env;

pub(super) struct Site {
    pub(super) root: PathBuf,
    pub(super) parent: PathBuf,
    pub(super) source_article: PathBuf,
}

pub(super) fn make_site(base: &Path, name: &str, layout: Layout) -> Site {
    let root = base.join(name);
    let collection = root.join(local_path(layout.collection()));
    let dist = root
        .join(local_path(layout.default_homepage()))
        .parent()
        .unwrap()
        .to_owned();
    let parent = base.join("publications");
    fs::create_dir_all(&collection).unwrap();
    fs::create_dir_all(dist.join("assets")).unwrap();
    fs::create_dir_all(&parent).unwrap();
    let config = if layout == Layout::Astro {
        "astro.config.mjs"
    } else {
        "hugo.toml"
    };
    fs::write(root.join(config), "# fixture config").unwrap();
    let source_article = collection.join("entry.md");
    fs::write(&source_article, "# Local draft").unwrap();
    fs::write(dist.join("index.html"), "<h1>Entry</h1>").unwrap();
    fs::write(dist.join("assets/theme.css"), b"p{color:green}").unwrap();
    Site {
        root: root.canonicalize().unwrap(),
        parent,
        source_article,
    }
}

#[test]
fn publishes_only_the_reviewed_astro_and_hugo_builds() {
    let dir = tempfile::tempdir().unwrap();
    let mut plans = Plans::default();
    for (name, layout) in [
        ("Astro站点", Layout::Astro),
        ("Hugo", Layout::Hugo("content/posts")),
    ] {
        let Site {
            root,
            parent,
            source_article,
        } = make_site(dir.path(), name, layout);
        let review = plans
            .install("workspace-a", &root, Some(&parent))
            .unwrap()
            .unwrap();
        assert_eq!(review.files, ["assets/theme.css", "index.html"]);
        assert!(
            review
                .source
                .ends_with(Path::new(layout.default_homepage()).parent().unwrap())
        );
        assert_eq!(
            review.destination,
            presented(&parent.canonicalize().unwrap()).join(name)
        );
        assert!(!review.destination.exists());
        assert!(
            plans
                .take("workspace-b", &root, &review.confirmation_id)
                .is_err()
        );
        let plan = plans
            .take("workspace-a", &root, &review.confirmation_id)
            .unwrap();
        let report = plan.commit().unwrap();
        assert!(report.verified);
        assert_eq!(report.files, 2);
        assert_eq!(report.destination, review.destination);
        assert_eq!(
            fs::read(report.destination.join("index.html")).unwrap(),
            b"<h1>Entry</h1>"
        );
        assert_eq!(
            fs::read(report.destination.join("assets/theme.css")).unwrap(),
            b"p{color:green}"
        );
        assert_eq!(fs::read(source_article).unwrap(), b"# Local draft");
        assert!(!report.destination.join("entry.md").exists());
        assert!(
            plans
                .take("workspace-a", &root, &review.confirmation_id)
                .is_err()
        );
    }
}

#[test]
fn cancellation_and_expiration_create_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let Site { root, parent, .. } = make_site(dir.path(), "site", Layout::Astro);
    assert_eq!(
        Publication::inspect(&root, &root).err(),
        Some(INVALID_TARGET)
    );
    let mut plans = Plans::default();
    let review = plans
        .install("window", &root, Some(&parent))
        .unwrap()
        .unwrap();
    // The cancel route consumes the same plan without committing it.
    drop(
        plans
            .take("window", &root, &review.confirmation_id)
            .unwrap(),
    );
    assert!(
        plans
            .take("window", &root, &review.confirmation_id)
            .is_err()
    );
    assert_eq!(parent.read_dir().unwrap().count(), 0);
    let review = plans
        .install("window", &root, Some(&parent))
        .unwrap()
        .unwrap();
    plans.0.get_mut("window").unwrap().expires = Instant::now();
    assert!(
        plans
            .take("window", &root, &review.confirmation_id)
            .is_err()
    );
    assert!(plans.install("window", &root, None).unwrap().is_none());
    assert_eq!(parent.read_dir().unwrap().count(), 0);
}

#[test]
fn stale_output_and_target_conflict_keep_the_source_and_other_files() {
    let dir = tempfile::tempdir().unwrap();
    let Site {
        root,
        parent,
        source_article,
    } = make_site(dir.path(), "site", Layout::Astro);
    let plan = Publication::inspect(&root, &parent).unwrap();
    fs::write(root.join("dist/index.html"), "<h1>Shift</h1>").unwrap();
    assert_eq!(plan.commit().err(), Some(CHANGED));
    assert_eq!(parent.read_dir().unwrap().count(), 0);
    let plan = Publication::inspect(&root, &parent).unwrap();
    let existing = parent.join("site");
    fs::create_dir(&existing).unwrap();
    fs::write(existing.join("owned.txt"), b"original destination content").unwrap();
    assert_eq!(plan.commit().err(), Some(INVALID_TARGET));
    assert_eq!(
        fs::read(existing.join("owned.txt")).unwrap(),
        b"original destination content"
    );
    assert_eq!(fs::read(source_article).unwrap(), b"# Local draft");
    assert_eq!(parent.read_dir().unwrap().count(), 1);
}

#[test]
fn records_confirmed_results_and_reopens_history_in_the_right_profile_and_site() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("profile");
    let Site { root, parent, .. } = make_site(dir.path(), "blog", Layout::Astro);
    let other = make_site(&dir.path().join("another"), "blog", Layout::Astro);
    let owner = "history-test";
    assert!(publish_history::recent(&profile, &root).unwrap().is_empty());
    assert!(!profile.exists());

    let preview = prepare(owner, &root, Some(&parent)).unwrap().unwrap();
    cancel(owner, &root, &preview.confirmation_id).unwrap();
    assert!(publish_history::recent(&profile, &root).unwrap().is_empty());
    assert!(!preview.destination.exists());

    let preview = prepare(owner, &root, Some(&parent)).unwrap().unwrap();
    fs::write(
        root.join("dist/index.html"),
        "<h1>Changed after review</h1>",
    )
    .unwrap();
    assert_eq!(
        confirm(owner, &root, &preview.confirmation_id, &profile)
            .err()
            .as_deref(),
        Some(CHANGED)
    );
    assert!(!preview.destination.exists());

    let preview = prepare(owner, &root, Some(&parent)).unwrap().unwrap();
    let artifact = Manifest::read(&root.join("dist")).unwrap().digest();
    let receipt = confirm(owner, &root, &preview.confirmation_id, &profile).unwrap();
    assert!(receipt.verified && receipt.history_saved);
    assert_eq!(
        fs::read(receipt.destination.join("index.html")).unwrap(),
        b"<h1>Changed after review</h1>"
    );

    // Each read opens a new connection. No pending confirmation or live window is needed.
    let recent = serde_json::to_value(publish_history::recent(&profile, &root).unwrap()).unwrap();
    let records = recent.as_array().unwrap();
    assert_eq!(records.len(), 2);
    assert_eq!(records[0]["outcome"], "verified");
    assert_eq!(records[0]["files"], 2);
    assert_eq!(records[0]["digest"], artifact);
    assert_eq!(
        records[0]["destination"],
        preview.destination.to_str().unwrap()
    );
    assert!(records[0]["completedAt"].as_str().is_some());
    assert_eq!(records[1]["outcome"], "failed");
    assert_eq!(records[1]["error"], CHANGED);
    assert_ne!(records[1]["digest"], artifact);
    assert!(publish_history::recent(&profile, &other.root)
        .unwrap()
        .is_empty());
    assert!(
        publish_history::recent(&dir.path().join("second-profile"), &root)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn unavailable_history_prevents_publication_and_unfinished_records_remain_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("profile");
    let Site { root, parent, .. } = make_site(dir.path(), "blog", Layout::Astro);
    let owner = "history-storage-test";
    let bad_profile = dir.path().join("not-a-directory");
    fs::write(&bad_profile, b"preserve me").unwrap();
    let preview = prepare(owner, &root, Some(&parent)).unwrap().unwrap();
    assert_eq!(
        confirm(owner, &root, &preview.confirmation_id, &bad_profile)
            .err()
            .as_deref(),
        Some(publish_history::UNAVAILABLE)
    );
    assert!(!preview.destination.exists());
    assert_eq!(fs::read(&bad_profile).unwrap(), b"preserve me");

    let history = publish_history::History::open(&profile).unwrap();
    let manifest = Manifest::read(&root.join("dist")).unwrap();
    history
        .start(
            &root,
            &preview.source,
            &preview.destination,
            &manifest.digest(),
            2,
        )
        .unwrap();
    drop(history);
    let recent = serde_json::to_value(publish_history::recent(&profile, &root).unwrap()).unwrap();
    assert_eq!(recent[0]["outcome"], "pending");
    assert_eq!(recent[0]["completedAt"], serde_json::Value::Null);
    assert!(!preview.destination.exists());
}

fn review_destination_changes(
    profile: &Path,
    root: &Path,
    destination: &Path,
    article: &str,
    source: &Path,
    media: &Path,
) {
    let original_source = fs::read(source).unwrap();
    let original_media = fs::read(media).unwrap();
    let db = profile.join("blog-publish-history.sqlite3");
    let receipt = fs::read(&db).unwrap();
    let records = serde_json::to_value(publish_history::recent(profile, root).unwrap()).unwrap();
    let id = records[0]["id"].as_i64().unwrap();
    let read = |picked: Option<&Path>| {
        serde_json::to_value(recheck::review(profile, root, id, picked).unwrap()).unwrap()
    };
    assert_eq!(read(None)["changes"], serde_json::json!({}));
    assert_eq!(read(None)["complete"], true);

    // Change the bytes without changing the file size.
    let mut changed = fs::read(destination.join(article)).unwrap();
    changed[0] ^= 1;
    fs::write(destination.join(article), &changed).unwrap();
    fs::remove_file(destination.join("assets/theme.css")).unwrap();
    fs::write(destination.join("extra.txt"), b"new file").unwrap();
    fs::hard_link(source, destination.join("linked.txt")).unwrap();
    let locked = OpenOptions::new()
        .write(true)
        .share_mode(0)
        .open(destination.join("index.html"))
        .unwrap();
    let checked = read(None);
    assert_eq!(checked["status"], "compared");
    assert_eq!(checked["complete"], false);
    assert_eq!(
        checked["changes"],
        serde_json::json!({
            (article): "changed",
            "assets/theme.css": "missing",
            "extra.txt": "added",
            "index.html": "unreadable",
            "linked.txt": "unreadable"
        })
    );
    drop(locked);
    assert_eq!(fs::read(destination.join(article)).unwrap(), changed);
    assert!(!destination.join("assets/theme.css").exists());
    assert_eq!(
        fs::read(destination.join("extra.txt")).unwrap(),
        b"new file"
    );

    let assets = destination.join("assets");
    fs::remove_dir(&assets).unwrap();
    let junction = crate::process_command::new_command("cmd.exe")
        .args(["/d", "/c", "mklink", "/J", "assets"])
        .arg(presented(media.parent().unwrap()))
        .current_dir(destination)
        .output()
        .unwrap();
    assert!(junction.status.success(), "{junction:?}");
    let checked = read(None);
    assert_eq!(checked["complete"], false);
    assert_eq!(checked["changes"]["assets"], "unreadable");
    assert!(checked["changes"].get("assets/theme.css").is_none());
    fs::remove_dir(&assets).unwrap();

    let moved = destination.with_file_name("renamed-local-output");
    fs::rename(destination, &moved).unwrap();
    assert_eq!(read(None)["status"], "targetUnavailable");
    fs::create_dir(destination).unwrap();
    assert_eq!(read(None)["status"], "targetUnavailable");
    assert_eq!(read(Some(destination))["status"], "targetUnavailable");
    assert_eq!(
        read(Some(&presented(root)))["status"],
        "outsideAuthorizedFolder"
    );
    let located = read(Some(&moved));
    assert_eq!(located["status"], "compared");
    assert_eq!(located["destination"], moved.to_str().unwrap());
    assert_eq!(read(None)["status"], "targetUnavailable");
    let parent = destination.parent().unwrap();
    fs::rename(parent, parent.with_file_name("moved-parent")).unwrap();
    fs::create_dir(parent).unwrap();
    assert_eq!(read(Some(&moved))["status"], "targetUnavailable");
    assert_eq!(fs::read(source).unwrap(), original_source);
    assert_eq!(fs::read(media).unwrap(), original_media);
    assert_eq!(fs::read(db).unwrap(), receipt);
}

#[test]
fn rechecks_synthetic_astro_and_hugo_outputs_without_writing() {
    for (name, layout) in [
        ("Astro站点", Layout::Astro),
        ("Hugo", Layout::Hugo("content/posts")),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path().join("profile");
        let Site {
            root,
            parent,
            source_article,
        } = make_site(dir.path(), name, layout);
        let output = root.join(local_path(layout.default_homepage()));
        let output = output.parent().unwrap();
        fs::write(output.join("entry.html"), "<p>Article body</p>").unwrap();
        let preview = prepare("review-fixture", &root, Some(&parent))
            .unwrap()
            .unwrap();
        let report = confirm("review-fixture", &root, &preview.confirmation_id, &profile).unwrap();
        assert!(report.verified && report.history_saved);
        review_destination_changes(
            &profile,
            &root,
            &report.destination,
            "entry.html",
            &source_article,
            &output.join("assets/theme.css"),
        );
    }
}

#[test]
fn legacy_receipts_are_read_only_and_not_used_as_file_authorization() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let Site { root, parent, .. } = make_site(dir.path(), "old-blog", Layout::Astro);
    let preview = prepare("legacy-fixture", &root, Some(&parent))
        .unwrap()
        .unwrap();
    let history = publish_history::History::open(profile).unwrap();
    let id = history
        .start(&root, &preview.source, &preview.destination, "digest", 2)
        .unwrap();
    history.finish(id, "verified", None, None).unwrap();
    drop(history);
    cancel("legacy-fixture", &root, &preview.confirmation_id).unwrap();
    let db = profile.join("blog-publish-history.sqlite3");
    let connection = rusqlite::Connection::open(&db).unwrap();
    connection
        .execute_batch("DROP TABLE publication_baselines")
        .unwrap();
    drop(connection);
    let before = fs::read(&db).unwrap();
    let other = make_site(&dir.path().join("other"), "old-blog", Layout::Astro);
    for picked in [None, Some(other.parent.as_path())] {
        assert!(matches!(
            recheck::review(profile, &root, id, picked).unwrap(),
            recheck::Report::BaselineUnavailable
        ));
    }
    assert!(recheck::review(profile, &other.root, id, None).is_err());
    assert!(recheck::review(&dir.path().join("other-profile"), &root, id, None).is_err());
    assert_eq!(publish_history::recent(profile, &root).unwrap().len(), 1);
    assert_eq!(fs::read(db).unwrap(), before);
}

#[test]
fn refuses_linked_output_and_missing_homepage() {
    let dir = tempfile::tempdir().unwrap();
    let Site { root, parent, .. } = make_site(dir.path(), "site", Layout::Astro);
    fs::remove_file(root.join("dist/index.html")).unwrap();
    assert_eq!(
        Publication::inspect(&root, &parent).err(),
        Some("blog_publish_output_missing")
    );
    fs::write(root.join("dist/index.html"), "<h1>Entry</h1>").unwrap();
    let status = crate::process_command::new_command("cmd.exe")
        .args(["/d", "/c", "mklink", "/J", "linked", r"..\..\publications"])
        .current_dir(presented(&root.join("dist")))
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");
    assert_eq!(
        Publication::inspect(&root, &parent).err(),
        Some("blog_publish_output_invalid")
    );
    assert_eq!(parent.read_dir().unwrap().count(), 0);
}

#[test]
fn refuses_an_ordinary_replacement_of_the_reviewed_parent() {
    let dir = tempfile::tempdir().unwrap();
    let Site { root, parent, .. } = make_site(dir.path(), "site", Layout::Astro);
    let plan = Publication::inspect(&root, &parent).unwrap();
    let original = parent.with_file_name("original-parent");
    fs::rename(&parent, &original).unwrap();
    fs::create_dir(&parent).unwrap();
    assert_eq!(plan.commit().err(), Some(INVALID_TARGET));
    assert_eq!(parent.read_dir().unwrap().count(), 0);
    assert_eq!(original.read_dir().unwrap().count(), 0);
}

#[test]
fn refuses_to_create_paths_through_a_junction_in_the_staging_tree() {
    let dir = tempfile::tempdir().unwrap();
    let stage = dir.path().join("stage");
    let outside = dir.path().join("outside");
    fs::create_dir(&stage).unwrap();
    fs::create_dir(&outside).unwrap();
    let stage_handle = windows_directory::open(&stage, true).unwrap();
    let status = crate::process_command::new_command("cmd.exe")
        .args(["/d", "/c", "mklink", "/J", "assets", r"..\outside"])
        .current_dir(&stage)
        .output()
        .unwrap();
    assert!(status.status.success(), "{status:?}");
    assert!(hold_child_directories(&stage, &stage.join("assets/missing"), true).is_err());
    assert_eq!(outside.read_dir().unwrap().count(), 0);
    drop(stage_handle);
}

#[test]
#[ignore = "uses two explicitly supplied owned external build fixtures"]
fn real_generated_astro_and_hugo_outputs() {
    for (variable, layout) in [
        ("ZICODE_BLOG_OWNED_ASTRO", Layout::Astro),
        ("ZICODE_BLOG_OWNED_HUGO", Layout::Hugo("content/posts")),
    ] {
        let root = PathBuf::from(env::var_os(variable).expect("owned generated site is required"));
        let root = root.canonicalize().unwrap();
        let output = root.join(local_path(layout.default_homepage()));
        let parent = tempfile::tempdir_in(root.parent().unwrap()).unwrap();
        assert!(
            fs::read_to_string(output)
                .unwrap()
                .contains("Studio QA homepage")
        );
        let article = root.join(local_path(layout.collection())).join("entry.md");
        let original_source = fs::read(&article).unwrap();
        let css = root
            .join(local_path(layout.default_homepage()))
            .parent()
            .unwrap()
            .join("assets/theme.css");
        let original_css = fs::read(&css).unwrap();
        let first = prepare("fixture", &root, Some(parent.path()))
            .unwrap()
            .unwrap();
        cancel("fixture", &root, &first.confirmation_id).unwrap();
        assert_eq!(parent.path().read_dir().unwrap().count(), 0);
        let review = prepare("fixture", &root, Some(parent.path()))
            .unwrap()
            .unwrap();
        let profile = tempfile::tempdir().unwrap();
        let report = confirm("fixture", &root, &review.confirmation_id, profile.path()).unwrap();
        assert!(report.verified);
        assert!(
            fs::read_to_string(report.destination.join("blog/entry/index.html"))
                .unwrap()
                .contains("Studio QA article")
        );
        assert_eq!(
            fs::read(report.destination.join("assets/theme.css")).unwrap(),
            original_css
        );
        assert_eq!(fs::read(&article).unwrap(), original_source);
        review_destination_changes(
            profile.path(),
            &root,
            &report.destination,
            "blog/entry/index.html",
            &article,
            &css,
        );
        println!(
            "{}: {} verified files and zero cancellation writes",
            layout.framework(),
            report.files
        );
    }
}

#[test]
fn snapshot_copy_pins_parent_directories_between_adjacent_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().canonicalize().unwrap();
    let source = root.join("source");
    let target = root.join("target");
    fs::create_dir_all(source.join("package")).unwrap();
    fs::create_dir(&target).unwrap();
    fs::write(source.join("package/a.js"), "first").unwrap();
    fs::write(source.join("package/b.js"), "second").unwrap();
    let manifest = Manifest::read_dependencies(&source).unwrap();
    let attempts = std::cell::Cell::new(0);
    manifest
        .copy_snapshot(&source, &target, || {
            if attempts.replace(attempts.get() + 1) == 1 {
                assert!(fs::rename(source.join("package"), root.join("moved-source")).is_err());
                assert!(fs::rename(target.join("package"), root.join("moved-target")).is_err());
            }
            Ok(())
        })
        .unwrap();
    assert_eq!(attempts.get(), 2);
    assert_eq!(fs::read(target.join("package/b.js")).unwrap(), b"second");
}
