use super::{tests::make_site, *};
use std::cell::Cell;

#[test]
fn republishes_recorded_astro_and_hugo_bytes_to_two_independent_destinations() {
    for (owner, layout) in [
        ("historical-astro", Layout::Astro),
        ("historical-hugo", Layout::Hugo("content/posts")),
    ] {
        let work = tempfile::tempdir().unwrap();
        let site = make_site(work.path(), owner, layout);
        let root = &site.root;
        let profile = work.path().join("profile");
        let original = prepare(owner, root, Some(&site.parent)).unwrap().unwrap();
        assert!(
            confirm(owner, root, &original.confirmation_id, &profile)
                .unwrap()
                .verified
        );
        let original_manifest =
            Manifest::read(&original.destination.canonicalize().unwrap()).unwrap();
        let records =
            || serde_json::to_value(publish_history::recent(&profile, root).unwrap()).unwrap();
        let id = records()[0]["id"].as_i64().unwrap();
        // The source workspace can have a newer build; this action uses the receipt's bytes.
        let build_homepage = root.join(local_path(layout.default_homepage()));
        fs::write(&build_homepage, b"<h1>Newer build</h1>").unwrap();

        let first = work.path().join("first");
        fs::create_dir(&first).unwrap();
        let second = work.path().join("second");
        fs::create_dir(&second).unwrap();
        let preview = |parent: &Path| republish::prepare(owner, root, Some(parent), &profile, id);
        assert!(republish::prepare(owner, root, None, &profile, id)
            .unwrap()
            .is_none());
        let cancelled = preview(&first).unwrap().unwrap();
        assert_eq!(cancelled.files, ["assets/theme.css", "index.html"]);
        assert_eq!(cancelled.source, original.destination);
        assert_ne!(cancelled.source, cancelled.destination);
        assert_eq!(first.read_dir().unwrap().count(), 0);
        cancel(owner, root, &cancelled.confirmation_id).unwrap();
        assert_eq!(records().as_array().unwrap().len(), 1);

        let stale = preview(&first).unwrap().unwrap();
        let old_index = original.destination.join("index.html");
        fs::write(&old_index, b"<h1>Drift</h1>").unwrap();
        assert_eq!(
            confirm(owner, root, &stale.confirmation_id, &profile)
                .err()
                .as_deref(),
            Some(CHANGED)
        );
        assert_eq!(first.read_dir().unwrap().count(), 0);
        assert!(preview(&first).is_err());
        assert_eq!(fs::read(&old_index).unwrap(), b"<h1>Drift</h1>");
        fs::write(&old_index, b"<h1>Entry</h1>").unwrap();
        assert_eq!(preview(&original.destination).err(), Some(INVALID_TARGET));

        for parent in [&first, &second] {
            let review = preview(parent).unwrap().unwrap();
            let receipt = confirm(owner, root, &review.confirmation_id, &profile).unwrap();
            assert!(receipt.verified && receipt.history_saved);
            assert_eq!(receipt.destination, review.destination);
            for name in original_manifest.names() {
                assert_eq!(
                    fs::read(receipt.destination.join(local_path(name))).unwrap(),
                    fs::read(original.destination.join(local_path(name))).unwrap()
                );
            }
            assert_eq!(records()[0]["digest"], original_manifest.digest());
            assert_eq!(
                records()[0]["source"],
                original.destination.to_str().unwrap()
            );
        }
        assert_eq!(records().as_array().unwrap().len(), 4);
        assert_eq!(records()[2]["outcome"], "failed");
        assert_eq!(fs::read(build_homepage).unwrap(), b"<h1>Newer build</h1>");
        assert_eq!(fs::read(site.source_article).unwrap(), b"# Local draft");
    }
}

#[test]
fn staging_write_failure_and_late_conflict_leave_owned_files_in_place() {
    let work = tempfile::tempdir().unwrap();
    let site = make_site(work.path(), "site", Layout::Astro);
    let owner = "historical-atomic";
    let root = &site.root;
    let profile = work.path().join("profile");
    let original = prepare(owner, root, Some(&site.parent)).unwrap().unwrap();
    confirm(owner, root, &original.confirmation_id, &profile).unwrap();
    let id = serde_json::to_value(publish_history::recent(&profile, root).unwrap()).unwrap()[0]
        ["id"]
        .as_i64()
        .unwrap();
    let parent = work.path().join("destination");
    fs::create_dir(&parent).unwrap();

    for late_conflict in [false, true] {
        let preview = republish::prepare(owner, root, Some(&parent), &profile, id)
            .unwrap()
            .unwrap();
        let plan = PLANS
            .lock()
            .unwrap()
            .take(owner, root, &preview.confirmation_id)
            .unwrap();
        if !late_conflict {
            fs::create_dir(&preview.destination).unwrap();
            assert_eq!(plan.commit_to().err(), Some(INVALID_TARGET));
            fs::remove_dir(&preview.destination).unwrap();
        }
        let calls = Cell::new(0);
        assert_eq!(
            plan.install_to(|| {
                if calls.replace(calls.get() + 1) == 1 {
                    if late_conflict {
                        fs::create_dir(&preview.destination).unwrap();
                        fs::write(preview.destination.join("owned.txt"), b"keep").unwrap();
                    } else {
                        // The first file is already staged. Make the OS refuse create_new
                        // for the next file so cleanup is exercised after a partial write.
                        let stage = parent.read_dir().unwrap().next().unwrap().unwrap().path();
                        assert!(stage.join("assets/theme.css").is_file());
                        fs::create_dir(stage.join("index.html")).unwrap();
                    }
                }
                Ok(())
            })
            .err(),
            Some(WRITE_FAILED)
        );
        assert_eq!(
            parent.read_dir().unwrap().count(),
            usize::from(late_conflict)
        );
        if late_conflict {
            assert_eq!(
                fs::read(preview.destination.join("owned.txt")).unwrap(),
                b"keep"
            );
        }
    }
    let retry = work.path().join("retry");
    fs::create_dir(&retry).unwrap();
    let preview = republish::prepare(owner, root, Some(&retry), &profile, id)
        .unwrap()
        .unwrap();
    let plan = PLANS
        .lock()
        .unwrap()
        .take(owner, root, &preview.confirmation_id)
        .unwrap();
    let calls = Cell::new(0);
    let media = original.destination.join("assets/theme.css");
    assert_eq!(
        plan.install_to(|| {
            if calls.replace(calls.get() + 1) == 1 {
                // Modify the first file after it was copied. The staged bytes still
                // match the receipt, but the historical source no longer does.
                fs::write(&media, b"p{color:black}").unwrap();
            }
            Ok(())
        })
        .err(),
        Some(CHANGED)
    );
    assert_eq!(retry.read_dir().unwrap().count(), 0);
    assert_eq!(fs::read(&media).unwrap(), b"p{color:black}");
    assert_eq!(
        fs::read(original.destination.join("index.html")).unwrap(),
        b"<h1>Entry</h1>"
    );
    assert_eq!(fs::read(site.source_article).unwrap(), b"# Local draft");
}

#[test]
fn rejects_unbound_history_replaced_folders_and_private_paths() {
    let work = tempfile::tempdir().unwrap();
    let site = make_site(work.path(), "site", Layout::Astro);
    let owner = "historical-unavailable";
    let root = &site.root;
    let profile = work.path().join("profile");
    let parent = work.path().join("next");
    fs::create_dir(&parent).unwrap();
    let original = prepare(owner, root, Some(&site.parent)).unwrap().unwrap();
    confirm(owner, root, &original.confirmation_id, &profile).unwrap();
    let manifest = Manifest::read(&root.join("dist")).unwrap();
    let db = publish_history::History::open(&profile).unwrap();
    let legacy_id = db
        .start(
            root,
            &original.source,
            &original.destination,
            &manifest.digest(),
            2,
        )
        .unwrap();
    db.finish(legacy_id, "verified", None, None).unwrap();
    let preview = |id| republish::prepare(owner, root, Some(&parent), &profile, id);
    assert_eq!(
        preview(legacy_id).err(),
        Some("blog_publish_historical_artifact_unavailable")
    );

    let original_id = legacy_id - 1;
    let moved = original.destination.with_file_name("moved");
    fs::rename(&original.destination, &moved).unwrap();
    fs::create_dir_all(original.destination.join("assets")).unwrap();
    for name in manifest.names() {
        fs::copy(
            moved.join(local_path(name)),
            original.destination.join(local_path(name)),
        )
        .unwrap();
    }
    assert_eq!(
        preview(original_id).err(),
        Some("blog_publish_historical_artifact_unavailable")
    );

    let unsafe_parent = work.path().join("old-publications");
    fs::create_dir(&unsafe_parent).unwrap();
    fs::write(
        root.join("dist/assets/.ENV.production"),
        "synthetic private data",
    )
    .unwrap();
    let unsafe_review = prepare(owner, root, Some(&unsafe_parent)).unwrap().unwrap();
    confirm(owner, root, &unsafe_review.confirmation_id, &profile).unwrap();
    let unsafe_id = serde_json::to_value(publish_history::recent(&profile, root).unwrap()).unwrap()
        [0]["id"]
        .as_i64()
        .unwrap();
    assert_eq!(
        preview(unsafe_id).err(),
        Some("blog_publish_historical_artifact_private")
    );
    assert_eq!(parent.read_dir().unwrap().count(), 0);
}
