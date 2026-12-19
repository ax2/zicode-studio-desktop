use super::{
    changed_display_paths, head, pending, require_upstream, run, site, status, sync_reviewed,
};
use std::{
    fs,
    path::{Path, PathBuf},
};

const ARTICLE: &str = "src/content/blog/one.md";
const FIRST_REVISION: &str =
    "---\ntitle: First writer\nother: keep this metadata\n---\nA's draft.\n";
const SECOND_REVISION: &str =
    "---\ntitle: Second writer\nother: keep this metadata\n---\nB's draft.\n";

struct Checkouts {
    _temp: tempfile::TempDir,
    origin: PathBuf,
    first: PathBuf,
    second: PathBuf,
}

impl Checkouts {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let origin = temp.path().join("origin.git");
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        fs::create_dir(&origin).unwrap();
        fs::create_dir(&first).unwrap();
        run(&origin, &["init", "--bare", "--initial-branch=main"]).unwrap();
        run(&first, &["init", "--initial-branch=main"]).unwrap();
        Self::identity(&first);
        run(
            &first,
            &["remote", "add", "origin", origin.to_str().unwrap()],
        )
        .unwrap();
        fs::create_dir_all(first.join(site::COLLECTION)).unwrap();
        fs::write(first.join(ARTICLE), "Initial post.\n").unwrap();
        fs::write(first.join("astro.config.mjs"), "").unwrap();
        run(&first, &["add", "--", ARTICLE, "astro.config.mjs"]).unwrap();
        run(&first, &["commit", "-m", "Initial article"]).unwrap();
        run(&first, &["push", "-u", "origin", "main"]).unwrap();
        run(
            temp.path(),
            &[
                "clone",
                "--config",
                "core.autocrlf=false",
                origin.to_str().unwrap(),
                "second",
            ],
        )
        .unwrap();
        Self::identity(&second);
        Self {
            _temp: temp,
            origin,
            first,
            second,
        }
    }

    fn identity(repo: &Path) {
        run(repo, &["config", "user.name", "Blog sync test"]).unwrap();
        run(repo, &["config", "user.email", "blog-test@example.invalid"]).unwrap();
        run(repo, &["config", "commit.gpgsign", "false"]).unwrap();
        run(repo, &["config", "core.autocrlf", "false"]).unwrap();
    }

    fn push_url(&self, path: &Path) {
        run(
            &self.first,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                path.to_str().unwrap(),
            ],
        )
        .unwrap();
    }
}

fn push_article(repo: &Path) -> Result<(), String> {
    let article = vec!["one.md".to_owned()];
    let review = super::reviewed_preview(repo, &article)?;
    sync_reviewed(
        repo,
        "main",
        "push",
        article.clone(),
        &article,
        &[],
        Some(&review.review_id),
    )
}

#[test]
fn reviewed_push_rejects_same_size_edits_and_changed_destination() {
    let checkouts = Checkouts::new();
    let repo = &checkouts.first;
    let base = head(repo).unwrap();
    let owners = vec!["one.md".to_owned()];
    fs::write(repo.join(ARTICLE), "Review A.\n").unwrap();
    let first = super::reviewed_preview(repo, &owners).unwrap();
    let attempt =
        |id: &str| sync_reviewed(repo, "main", "push", owners.clone(), &owners, &[], Some(id));
    fs::write(repo.join(ARTICLE), "Review B.\n").unwrap();
    assert_eq!(attempt(&first.review_id).unwrap_err(), "blog_git_refresh");
    let second = super::reviewed_preview(repo, &owners).unwrap();
    checkouts.push_url(&checkouts.origin.with_file_name("different.git"));
    assert_eq!(attempt(&second.review_id).unwrap_err(), "blog_git_refresh");
    assert_eq!(head(repo).unwrap(), base);
    assert_eq!(head(&checkouts.origin).unwrap(), base);
    assert_eq!(
        fs::read_to_string(repo.join(ARTICLE)).unwrap(),
        "Review B.\n"
    );
    checkouts.push_url(&checkouts.origin);
    let fresh = super::reviewed_preview(repo, &owners).unwrap();
    attempt(&fresh.review_id).unwrap();
    assert_eq!(head(repo).unwrap(), head(&checkouts.origin).unwrap());
    assert_ne!(head(repo).unwrap(), base);
}

fn retry_push(repo: &Path) -> Result<(), String> {
    let review = status(repo)?.pending_review;
    sync_reviewed(
        repo,
        "main",
        "push",
        vec![],
        &[],
        &[],
        review.as_ref().map(|r| r.review_id.as_str()),
    )
}

fn pending_first(checkouts: &Checkouts) -> String {
    fs::write(checkouts.first.join(ARTICLE), FIRST_REVISION).unwrap();
    fs::write(
        checkouts.first.join("private-draft.txt"),
        "A's local-only draft",
    )
    .unwrap();

    checkouts.push_url(&checkouts.origin.with_file_name("unavailable.git"));
    assert_eq!(
        push_article(&checkouts.first).unwrap_err(),
        "blog_git_push_pending"
    );
    let committed = head(&checkouts.first).unwrap();
    assert_eq!(
        pending(&checkouts.first, "main").as_deref(),
        Some(committed.as_str())
    );
    checkouts.push_url(&checkouts.origin);
    committed
}

#[test]
fn acknowledged_pending_revision_unblocks_after_the_peer_pushes_again() {
    let checkouts = Checkouts::new();
    let first_commit = pending_first(&checkouts);

    // Model a lost push acknowledgement: the pending state stays on the
    // first checkout, but a real Git transmission adds its exact OID upstream.
    run(&checkouts.first, &["push", "origin", "main"]).unwrap();
    sync_reviewed(&checkouts.second, "main", "pull", vec![], &[], &[], None).unwrap();
    assert_eq!(head(&checkouts.second).unwrap(), first_commit);
    assert_eq!(
        fs::read_to_string(checkouts.second.join(ARTICLE)).unwrap(),
        FIRST_REVISION
    );
    fs::write(checkouts.second.join(ARTICLE), SECOND_REVISION).unwrap();
    push_article(&checkouts.second).unwrap();
    let remote_tip = head(&checkouts.origin).unwrap();
    assert_ne!(remote_tip, first_commit);

    assert_eq!(
        sync_reviewed(&checkouts.first, "main", "pull", vec![], &[], &[], None).unwrap_err(),
        "blog_git_dirty"
    );
    assert!(status(&checkouts.first).unwrap().pending);
    let tracking_ref = ["rev-parse", "--verify", "refs/remotes/origin/main"];
    let tracked_before = run(&checkouts.first, &tracking_ref).unwrap();
    let fetch_head = checkouts.first.join(".git/FETCH_HEAD");
    assert!(!fetch_head.exists());
    retry_push(&checkouts.first).unwrap();
    assert!(!fetch_head.exists());
    assert_eq!(
        run(&checkouts.first, &tracking_ref).unwrap(),
        tracked_before
    );
    assert!(!status(&checkouts.first).unwrap().pending);
    assert_eq!(head(&checkouts.first).unwrap(), first_commit);
    assert_eq!(head(&checkouts.second).unwrap(), remote_tip);
    assert_eq!(head(&checkouts.origin).unwrap(), remote_tip);
    assert_eq!(
        fs::read_to_string(checkouts.first.join(ARTICLE)).unwrap(),
        FIRST_REVISION
    );
    assert_eq!(
        fs::read_to_string(checkouts.first.join("private-draft.txt")).unwrap(),
        "A's local-only draft"
    );
    assert_eq!(
        fs::read_to_string(checkouts.second.join(ARTICLE)).unwrap(),
        SECOND_REVISION
    );
    assert!(!checkouts.second.join("private-draft.txt").exists());

    // An explicit clean pull can now continue the cycle. The retry never
    // moved the draft or pulled either checkout on the user's behalf.
    let draft = checkouts.first.join("private-draft.txt");
    let moved_draft = checkouts.first.with_file_name("retained-draft.txt");
    fs::rename(&draft, &moved_draft).unwrap();
    sync_reviewed(&checkouts.first, "main", "pull", vec![], &[], &[], None).unwrap();
    assert_eq!(head(&checkouts.first).unwrap(), remote_tip);
    assert_eq!(
        fs::read_to_string(checkouts.first.join(ARTICLE)).unwrap(),
        SECOND_REVISION
    );
    fs::rename(moved_draft, &draft).unwrap();
    assert_eq!(fs::read_to_string(draft).unwrap(), "A's local-only draft");
}

#[test]
fn unpublished_pending_revision_stays_available_when_the_peer_diverges() {
    let checkouts = Checkouts::new();
    let first_commit = pending_first(&checkouts);

    fs::write(checkouts.second.join(ARTICLE), SECOND_REVISION).unwrap();
    push_article(&checkouts.second).unwrap();
    let remote_tip = head(&checkouts.origin).unwrap();
    assert_ne!(remote_tip, first_commit);

    assert_eq!(
        retry_push(&checkouts.first).unwrap_err(),
        "blog_git_push_diverged"
    );
    assert!(status(&checkouts.first).unwrap().pending);
    assert_eq!(
        pending(&checkouts.first, "main").as_deref(),
        Some(first_commit.as_str())
    );
    assert_eq!(head(&checkouts.first).unwrap(), first_commit);
    assert_eq!(head(&checkouts.origin).unwrap(), remote_tip);
    assert_eq!(
        fs::read_to_string(checkouts.first.join(ARTICLE)).unwrap(),
        FIRST_REVISION
    );
    assert_eq!(
        fs::read_to_string(checkouts.second.join(ARTICLE)).unwrap(),
        SECOND_REVISION
    );
}

#[test]
fn nested_site_reopens_pending_commit_without_exposing_it_to_other_sites() {
    const NESTED: &str = "nested-site";
    const NESTED_ARTICLE: &str = "nested-site/src/content/blog/one.md";
    let checkouts = Checkouts::new();
    let nested = checkouts.first.join(NESTED);
    let base = commit_files(
        &checkouts.first,
        &[
            ("nested-site/astro.config.mjs", ""),
            (NESTED_ARTICLE, "Initial nested blog article.\n"),
        ],
    );
    run(&checkouts.first, &["push", "origin", "main"]).unwrap();

    fs::write(checkouts.first.join(NESTED_ARTICLE), FIRST_REVISION).unwrap();
    checkouts.push_url(&checkouts.origin.with_file_name("unavailable.git"));
    assert_eq!(push_article(&nested).unwrap_err(), "blog_git_push_pending");
    let saved = head(&nested).unwrap();
    let count = run(&nested, &["rev-list", "--count", "HEAD"]).unwrap();
    assert_ne!(saved, base);
    assert_eq!(head(&checkouts.origin).unwrap(), base);
    assert!(status(&nested).unwrap().pending);
    assert!(!status(&checkouts.first).unwrap().pending);
    assert!(!status(&checkouts.second).unwrap().pending);
    assert_eq!(
        retry_push(&checkouts.first).unwrap_err(),
        "blog_git_unpublished"
    );
    assert_eq!(head(&checkouts.origin).unwrap(), base);

    checkouts.push_url(&checkouts.origin);
    retry_push(&nested).unwrap();
    assert_eq!(head(&nested).unwrap(), saved);
    assert_eq!(head(&checkouts.origin).unwrap(), saved);
    assert_eq!(
        run(&nested, &["rev-list", "--count", "HEAD"]).unwrap(),
        count
    );
    assert_eq!(
        fs::read_to_string(checkouts.first.join(NESTED_ARTICLE)).unwrap(),
        FIRST_REVISION
    );
    assert!(!status(&nested).unwrap().pending);
}

#[test]
fn different_recovery_errors_keep_the_same_pending_commit() {
    let checkouts = Checkouts::new();
    let oid = pending_first(&checkouts);
    run(&checkouts.first, &["branch", "--unset-upstream"]).unwrap();
    assert_eq!(
        require_upstream(&checkouts.first, "main").unwrap_err(),
        "blog_git_upstream"
    );
    assert!(status(&checkouts.first).unwrap().pending);

    run(
        &checkouts.first,
        &["branch", "--set-upstream-to", "origin/main"],
    )
    .unwrap();
    let missing = checkouts.origin.with_file_name("unavailable.git");
    run(
        &checkouts.first,
        &["remote", "set-url", "origin", missing.to_str().unwrap()],
    )
    .unwrap();
    assert_eq!(
        retry_push(&checkouts.first).unwrap_err(),
        "blog_git_remote_unavailable"
    );
    assert_eq!(head(&checkouts.first).unwrap(), oid);
    assert_eq!(
        pending(&checkouts.first, "main").as_deref(),
        Some(oid.as_str())
    );
    assert_eq!(
        fs::read_to_string(checkouts.first.join(ARTICLE)).unwrap(),
        FIRST_REVISION
    );
}

fn commit_files(repo: &Path, files: &[(&str, &str)]) -> String {
    for (path, content) in files {
        let path = repo.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }
    run(repo, &["add", "--", "."]).unwrap();
    run(repo, &["commit", "-m", "Edit owned fixture files"]).unwrap();
    head(repo).unwrap()
}

fn pull(repo: &Path) -> Result<(), String> {
    sync_reviewed(repo, "main", "pull", vec![], &[], &[], None)
}

fn pull_details(repo: &Path) -> serde_json::Value {
    let error = pull(repo).unwrap_err();
    serde_json::from_str(error.strip_prefix("blog_git_diverged:").unwrap()).unwrap()
}

#[test]
fn pull_reports_only_shared_changes_under_the_selected_site() {
    const SITE: &str = "nested-site";
    const SITE_ARTICLE: &str = "nested-site/src/content/blog/article with spaces.md";
    const OUTSIDE: &str = "outside.md";
    let checkouts = Checkouts::new();
    let first_site = checkouts.first.join(SITE);
    let second_site = checkouts.second.join(SITE);
    let common = commit_files(
        &checkouts.first,
        &[(SITE_ARTICLE, "original"), (OUTSIDE, "original")],
    );
    run(&checkouts.first, &["push", "origin", "main"]).unwrap();
    fs::create_dir(&second_site).unwrap();
    pull(&second_site).unwrap();
    assert_eq!(head(&checkouts.second).unwrap(), common);

    let first = commit_files(
        &checkouts.first,
        &[(SITE_ARTICLE, FIRST_REVISION), (OUTSIDE, "first outside")],
    );
    let second = commit_files(
        &checkouts.second,
        &[(SITE_ARTICLE, SECOND_REVISION), (OUTSIDE, "second outside")],
    );
    run(&checkouts.second, &["push", "origin", "main"]).unwrap();

    assert_eq!(
        pull_details(&first_site),
        serde_json::json!({
            "paths": ["src/content/blog/article with spaces.md"], "truncated": false,
        })
    );
    assert_eq!(head(&checkouts.first).unwrap(), first);
    assert_eq!(head(&checkouts.second).unwrap(), second);
    assert_eq!(head(&checkouts.origin).unwrap(), second);
    assert_eq!(
        fs::read_to_string(checkouts.first.join(SITE_ARTICLE)).unwrap(),
        FIRST_REVISION
    );
    assert_eq!(
        fs::read_to_string(checkouts.second.join(SITE_ARTICLE)).unwrap(),
        SECOND_REVISION
    );
    assert_eq!(
        fs::read_to_string(checkouts.first.join(OUTSIDE)).unwrap(),
        "first outside"
    );
}

#[test]
fn pull_distinguishes_local_ahead_from_disjoint_divergence() {
    let checkouts = Checkouts::new();
    let first = commit_files(&checkouts.first, &[(ARTICLE, FIRST_REVISION)]);
    assert_eq!(pull(&checkouts.first).unwrap_err(), "blog_git_diverged");

    let other_article = "src/content/blog/second.md";
    let second = commit_files(&checkouts.second, &[(other_article, SECOND_REVISION)]);
    run(&checkouts.second, &["push", "origin", "main"]).unwrap();
    assert_eq!(
        pull_details(&checkouts.first),
        serde_json::json!({"paths": [], "truncated": false})
    );
    assert_eq!(head(&checkouts.first).unwrap(), first);
    assert_eq!(head(&checkouts.origin).unwrap(), second);
    assert!(!checkouts.first.join(other_article).exists());
}

#[test]
fn pull_caps_the_number_of_displayed_paths() {
    let checkouts = Checkouts::new();
    let paths: Vec<_> = (0..22)
        .map(|i| format!("src/content/blog/{i:02}.md"))
        .collect();
    let files = |content| {
        paths
            .iter()
            .map(|path| (path.as_str(), content))
            .collect::<Vec<_>>()
    };
    commit_files(&checkouts.first, &files(FIRST_REVISION));
    commit_files(&checkouts.second, &files(SECOND_REVISION));
    run(&checkouts.second, &["push", "origin", "main"]).unwrap();
    assert_eq!(
        pull_details(&checkouts.first),
        serde_json::json!({"paths": &paths[..20], "truncated": true})
    );
}

#[test]
fn pull_marks_a_hidden_shared_path_as_incomplete() {
    let checkouts = Checkouts::new();
    // Exceed the UI's UTF-8 path budget without exceeding a filesystem component limit.
    // Git for Windows also counts the absolute temporary checkout prefix.
    #[cfg(windows)]
    for repo in [&checkouts.first, &checkouts.second] {
        run(repo, &["config", "--local", "core.longpaths", "true"]).unwrap();
    }
    let component = "文".repeat(56);
    let hidden = format!("src/content/blog/{component}/{component}/{component}.md");
    assert!(hidden.len() > 512);
    commit_files(
        &checkouts.first,
        &[(ARTICLE, FIRST_REVISION), (&hidden, FIRST_REVISION)],
    );
    commit_files(&checkouts.second, &[(&hidden, SECOND_REVISION)]);
    run(&checkouts.second, &["push", "origin", "main"]).unwrap();
    assert_eq!(
        pull_details(&checkouts.first),
        serde_json::json!({"paths": [], "truncated": true})
    );
}

#[test]
fn diagnostic_paths_omit_invalid_and_non_site_relative_entries() {
    let (paths, incomplete) = changed_display_paths(
        b"folder/with spaces.md\0/absolute.md\0C:drive.md\0outside/../file.md\0back\\slash.md\0new\nline.md\0.git /config\0\xff\0unterminated.md",
    );
    assert_eq!(
        paths.into_iter().collect::<Vec<_>>(),
        ["folder/with spaces.md"]
    );
    assert!(incomplete);
    assert!(!changed_display_paths(b"single.md\0").1);
    assert!(!changed_display_paths(b"").1);
}

#[test]
fn verified_release_links_use_workflows_and_revision_from_pushed_tree() {
    let checkouts = Checkouts::new();
    let root = &checkouts.first;
    fs::create_dir_all(root.join(".github/workflows")).unwrap();
    fs::write(root.join(".github/workflows/site.yml"), "name: Test only").unwrap();
    let workflows = root.join(".github/workflows");
    fs::create_dir(workflows.join("nested")).unwrap();
    for file in ["manual.yaml", "notes.txt", "nested/ignored.yml"] {
        fs::write(workflows.join(file), "fixture").unwrap();
    }
    run(root, &["add", ".github/workflows"]).unwrap();
    run(root, &["commit", "-m", "Add fixture workflow"]).unwrap();
    let review = || super::review_pushed_commit(root, "example/fixture", "main");
    assert_eq!(review().unwrap_err(), "blog_release_commit_mismatch");
    run(root, &["push", "origin", "main"]).unwrap();
    fs::write(root.join(".github/workflows/local.yml"), "untracked").unwrap();
    let receipt = review().unwrap();
    assert_eq!(receipt["commit"], head(root).unwrap());
    assert_eq!(
        receipt["workflows"],
        serde_json::json!(["manual.yaml", "site.yml"])
    );
    let nested = super::review_pushed_commit(&root.join("src"), "example/fixture", "main").unwrap();
    assert_eq!(nested, receipt);
}

#[test]
fn retry_rechecks_the_reviewed_destination_even_with_identical_history() {
    let checkouts = Checkouts::new();
    let repo = &checkouts.first;
    let original = head(&checkouts.origin).unwrap();
    let oid = pending_first(&checkouts);
    let review = status(repo).unwrap().pending_review.unwrap();
    assert_eq!(review.commit, oid);
    assert_eq!(review.repository, None);
    assert_eq!(
        sync_reviewed(repo, "main", "push", vec![], &[], &[], None),
        Err("blog_git_refresh".into())
    );
    let other = checkouts.origin.with_file_name("other.git");
    run(
        repo,
        &[
            "clone",
            "--bare",
            checkouts.origin.to_str().unwrap(),
            other.to_str().unwrap(),
        ],
    )
    .unwrap();
    run(
        repo,
        &["remote", "set-url", "origin", other.to_str().unwrap()],
    )
    .unwrap();
    checkouts.push_url(&other);
    assert_eq!(
        sync_reviewed(
            repo,
            "main",
            "push",
            vec![],
            &[],
            &[],
            Some(&review.review_id)
        ),
        Err("blog_git_refresh".into())
    );
    assert_eq!(head(&other).unwrap(), original);
    assert_eq!(head(&checkouts.origin).unwrap(), original);
    assert_eq!(pending(repo, "main"), Some(oid));
}
