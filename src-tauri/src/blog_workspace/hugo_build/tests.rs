use super::*;
use std::time::Duration;

fn test_site(temp: &Path) -> PathBuf {
    let site = temp.join("owned-hugo");
    for folder in ["content/posts", "layouts", "static/assets"] {
        fs::create_dir_all(site.join(folder)).unwrap();
    }
    fs::write(site.join("hugo.toml"), "title = 'Owned Hugo proof'").unwrap();
    fs::write(
        site.join("content/posts/entry.md"),
        "---\ntitle: Owned entry\nurl: /blog/entry/\n---\nOwned article body.",
    )
    .unwrap();
    fs::write(site.join("layouts/home.html"), "<h1>{{ .Site.Title }}</h1>").unwrap();
    fs::write(
        site.join("layouts/single.html"),
        "<article>{{ .Content }}</article>",
    )
    .unwrap();
    fs::write(site.join("static/assets/theme.css"), "p { color:green }").unwrap();
    site.canonicalize().unwrap()
}

#[test]
fn accepts_regular_site_files_and_rejects_configuration_that_broadens_scope() {
    let temp = tempfile::tempdir().unwrap();
    let root = test_site(temp.path());
    let reviewed = Inputs::inspect(&root).ok().unwrap();
    assert_eq!(reviewed.files.names().count(), 4);
    assert_eq!(reviewed.config, br#"{"title":"Owned Hugo proof"}"#);
    for extra in [
        "\n[module]\n",
        "\ntheme='some-theme'",
        "\ncontentDir = '../other'",
        "\n[security]\n",
    ] {
        fs::write(
            root.join("hugo.toml"),
            format!("title = 'Owned Hugo proof'{extra}"),
        )
        .unwrap();
        assert_eq!(
            Inputs::inspect(&root).err(),
            Some("blog_build_unsupported_config")
        );
    }
    fs::write(root.join("hugo.toml"), "title='Owned Hugo proof'").unwrap();
    fs::create_dir(root.join("config")).unwrap();
    assert_eq!(
        Inputs::inspect(&root).err(),
        Some("blog_build_unsupported_config")
    );
    assert!(!root.join("public").exists());
}

async fn finished(owner: &str, root: &Path) -> Status {
    tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            let current = status(owner, root).unwrap();
            if matches!(current.state, "completed" | "cancelled" | "failed") {
                return current;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap()
}

#[test]
fn rejects_a_changed_staged_executable_on_the_held_handle() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("hugo.exe");
    fs::write(&exe, b"unreviewed replacement").unwrap();
    let held = local_publish::open_regular(&exe).unwrap();
    assert!(runner::engine_image(&held).is_err());
    assert!(fs::write(&exe, b"another replacement").is_err());
}

#[tokio::test]
#[ignore = "requires the official pinned Hugo executable"]
async fn real_verified_windows_hugo_build_and_local_publication() {
    let exe = PathBuf::from(
        std::env::var_os("ZICODE_BLOG_OWNED_HUGO_EXE").expect("official pinned executable"),
    );
    let temp = tempfile::tempdir().unwrap();
    let root = test_site(temp.path());
    let saved = root.join("content/posts/entry.md");
    let source_bytes = fs::read(&saved).unwrap();
    let parent = fs::create_dir(temp.path().join("published"))
        .map(|_| temp.path().join("published"))
        .unwrap();
    let storage = fs::create_dir(temp.path().join("runtime"))
        .map(|_| temp.path().join("runtime"))
        .unwrap();
    let owner = "owned-pass";

    let review = prepare(owner, &root, Some(exe.clone()), None)
        .unwrap()
        .unwrap();
    assert!(start("another-window", &root, &review.id, &storage).is_err());
    discard(owner, &root, &review.id).unwrap();
    assert!(start(owner, &root, &review.id, &storage).is_err());
    assert_eq!(storage.read_dir().unwrap().count(), 0);

    let review = prepare(owner, &root, Some(exe.clone()), None)
        .unwrap()
        .unwrap();
    let running = start(owner, &root, &review.id, &storage).unwrap();
    assert_eq!(running.state, "running");
    assert!(start(owner, &root, &review.id, &storage).is_err());
    let current = finished(owner, &root).await;
    assert_eq!(
        current.state, "completed",
        "{:?} {}",
        current.error, current.diagnostics
    );
    let id = current.build_id.unwrap();
    let stage = output(owner, &root, &id).unwrap();
    assert!(!stage.path().join("runtime/hugo.exe").exists());
    assert!(!stage.path().join("source").exists());
    let review = local_publish::prepare_generated(owner, &root, Some(&parent), stage)
        .unwrap()
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    assert!(review["files"]
        .as_array()
        .unwrap()
        .iter()
        .any(|path| path == "blog/entry/index.html"));
    assert_eq!(parent.read_dir().unwrap().count(), 0);
    let confirmed = local_publish::confirm(
        owner,
        &root,
        review["confirmationId"].as_str().unwrap(),
        &storage,
    )
    .unwrap();
    assert_eq!(serde_json::to_value(confirmed).unwrap()["verified"], true);
    let published = parent.join("owned-hugo");
    assert!(fs::read_to_string(published.join("blog/entry/index.html"))
        .unwrap()
        .contains("Owned article body."));
    assert_eq!(
        fs::read_to_string(published.join("assets/theme.css")).unwrap(),
        "p { color:green }"
    );
    assert_eq!(fs::read(&saved).unwrap(), source_bytes);
    assert!(!root.join("public").exists());

    let saved_text = String::from_utf8(source_bytes.clone()).unwrap();
    let draft = Draft::inspect(
        &root,
        Some("entry.md"),
        Some(saved_text.replace("Owned article body.", "Unsaved Hugo preview proof.")),
        Some(&saved_text),
    )
    .unwrap();
    let review = prepare(owner, &root, Some(exe.clone()), Some(draft))
        .unwrap()
        .unwrap();
    start(owner, &root, &review.id, &storage).unwrap();
    let preview = finished(owner, &root).await;
    assert_eq!(
        preview.state, "completed",
        "{:?} {}",
        preview.error, preview.diagnostics
    );
    assert_eq!(preview.build_id.as_deref(), Some(id.as_str()));
    let preview_id = preview.preview_build_id.unwrap();
    assert!(output(owner, &root, &preview_id).is_err());
    let preview = preview_output(owner, &root, &preview_id).unwrap();
    assert!(
        fs::read_to_string(preview.path().join("public/blog/entry/index.html"))
            .unwrap()
            .contains("Unsaved Hugo preview proof.")
    );
    assert_eq!(fs::read(&saved).unwrap(), source_bytes);

    let review = prepare(owner, &root, Some(exe.clone()), None)
        .unwrap()
        .unwrap();
    start(owner, &root, &review.id, &storage).unwrap();
    assert!(cancel(owner, &parent, &review.id).is_err());
    let original_site = crate::process_command::working_directory(&root);
    let cancelled = cancel(owner, &original_site, &review.id).unwrap();
    assert_eq!(cancelled.state, "cancelling");
    let cancelled = finished(owner, &root).await;
    assert_eq!(cancelled.state, "cancelled");
    assert_eq!(cancelled.build_id.as_deref(), Some(id.as_str()));
    assert_eq!(fs::read(&saved).unwrap(), source_bytes);
    assert_eq!(
        fs::read_to_string(published.join("assets/theme.css")).unwrap(),
        "p { color:green }"
    );

    let receiver = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    receiver.set_nonblocking(true).unwrap();
    let port = receiver.local_addr().unwrap().port();
    fs::write(root.join("layouts/home.html"), format!(r#"{{{{ with resources.GetRemote "http://localhost:{port}/owned-fixture" }}}}{{{{ .Content }}}}{{{{ end }}}}"#)).unwrap();
    let review = prepare(owner, &root, Some(exe), None).unwrap().unwrap();
    start(owner, &root, &review.id, &storage).unwrap();
    let failed = finished(owner, &root).await;
    assert_eq!(failed.state, "failed");
    assert!(failed.diagnostics.contains("security.http.urls"));
    assert_eq!(
        receiver.accept().err().map(|error| error.kind()),
        Some(std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(failed.build_id.as_deref(), Some(id.as_str()));
    assert_eq!(fs::read(&saved).unwrap(), source_bytes);
    let mut registry = workspaces().unwrap();
    registry.remove(owner);
}

#[test]
fn a_preview_build_id_is_never_available_for_publication() {
    let temp = tempfile::tempdir().unwrap();
    let root = test_site(temp.path());
    let preview_id = Uuid::new_v4();
    let normal_id = Uuid::new_v4();
    let make_build = |id| Build {
        id,
        root: root.clone(),
        output: Output {
            directory: Arc::new(tempfile::tempdir().unwrap()),
            files: 1,
            diagnostics: String::new(),
        },
    };
    let owner = "preview-build-cannot-publish";
    workspaces().unwrap().insert(
        owner.to_owned(),
        Workspace {
            good: Some(make_build(normal_id)),
            preview: Some(make_build(preview_id)),
            ..Workspace::default()
        },
    );
    assert!(preview_output(owner, &root, &preview_id.to_string()).is_ok());
    assert!(output(owner, &root, &preview_id.to_string()).is_err());
    assert!(preview_output("another-owner", &root, &preview_id.to_string()).is_err());
    assert!(output(owner, &root, &normal_id.to_string()).is_ok());
    detach(owner);
}
