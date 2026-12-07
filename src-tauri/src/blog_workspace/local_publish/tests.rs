use super::*;
use std::env;

struct Site {
    root: PathBuf,
    parent: PathBuf,
    source_article: PathBuf,
}

fn make_site(base: &Path, name: &str, layout: Layout) -> Site {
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
        let original_css = fs::read(css).unwrap();
        let first = prepare("fixture", &root, Some(parent.path()))
            .unwrap()
            .unwrap();
        cancel("fixture", &root, &first.confirmation_id).unwrap();
        assert_eq!(parent.path().read_dir().unwrap().count(), 0);
        let review = prepare("fixture", &root, Some(parent.path()))
            .unwrap()
            .unwrap();
        let report = confirm("fixture", &root, &review.confirmation_id).unwrap();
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
        assert_eq!(fs::read(article).unwrap(), original_source);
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
