use super::*;
use crate::blog_workspace::{hugo_build, local_publish};
use std::time::Duration;

fn owned_site(root: &Path) -> PathBuf {
    let root = root.join("blog");
    for path in ["src/pages", "src/content/blog", "public/assets"] {
        fs::create_dir_all(root.join(path)).unwrap();
    }
    fs::write(
        root.join(CONFIG_NAME),
        "export default { output: 'static' };",
    )
    .unwrap();
    fs::write(
        root.join("src/content/blog/entry.md"),
        "---\ntitle: Owned post\n---\nOwned original Markdown.",
    )
    .unwrap();
    fs::write(
        root.join("src/content.config.ts"),
        r#"
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
export const collections = { blog: defineCollection({
    loader: glob({ pattern: '**/*.md', base: './src/content/blog' })
}) };
"#,
    )
    .unwrap();
    fs::write(
        root.join("src/pages/index.astro"),
        "<main>Owned homepage</main><script>const n: number = 1; console.info(n);</script>",
    )
    .unwrap();
    fs::write(
        root.join("src/pages/entry.astro"),
        r#"
---
import { getCollection, render } from 'astro:content';
const [entry] = await getCollection('blog');
const { Content } = await render(entry);
---
<article><Content /></article>
"#,
    )
    .unwrap();
    fs::write(root.join("public/assets/theme.css"), "body{color:#123}\n").unwrap();
    root.canonicalize().unwrap()
}

#[test]
fn astro_review_snapshots_static_source_without_copying_root_credentials_or_outputs() {
    let temp = tempfile::tempdir().unwrap();
    let root = owned_site(temp.path());
    fs::write(root.join(".env"), b"not part of an Astro snapshot").unwrap();
    fs::create_dir(root.join("dist")).unwrap();
    fs::write(root.join("dist/index.html"), b"existing output").unwrap();
    let approved = Inputs::inspect(&root).unwrap();
    assert!(!approved
        .names()
        .iter()
        .any(|path| path.starts_with("dist/") || path.ends_with(".env")));
    assert!(approved
        .names()
        .contains(&"src/content/blog/entry.md".to_string()));
    assert_eq!(
        approved.tsconfig,
        br#"{"extends":"astro/tsconfigs/strict"}"#
    );

    fs::write(root.join("src/.env"), b"hidden credential").unwrap();
    assert_eq!(Inputs::inspect(&root).err(), Some(CONFIG));
    fs::remove_file(root.join("src/.env")).unwrap();
    fs::write(root.join("tsconfig.json"), br#"{"extends":"../outside"}"#).unwrap();
    assert_eq!(Inputs::inspect(&root).err(), Some(CONFIG));
}

#[test]
fn astro_toolchain_rejects_unverified_bun_and_tools_inside_the_site() {
    let temp = tempfile::tempdir().unwrap();
    let root = owned_site(temp.path());
    let tools = temp.path().join("tools");
    fs::create_dir(&tools).unwrap();
    fs::write(tools.join("bun.exe"), b"unverified").unwrap();
    assert_eq!(Toolchain::inspect(&tools, &root).err(), Some(TOOL));
    assert_eq!(Toolchain::inspect(&root, &root).err(), Some(TOOL));
}

async fn wait_for_terminal(
    limit: Duration,
    mut poll: impl FnMut() -> Result<serde_json::Value, String>,
) -> Result<serde_json::Value, String> {
    let deadline = tokio::time::Instant::now() + limit;
    loop {
        let status = poll()?;
        if matches!(
            status["state"].as_str(),
            Some("completed" | "failed" | "cancelled")
        ) {
            return Ok(status);
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!("timed out; last status: {status}"));
        }
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
}

#[tokio::test]
async fn wait_for_terminal_preserves_failure_diagnostics_and_timeout_status() {
    let mut calls = 0;
    let status = wait_for_terminal(Duration::from_secs(1), || {
        calls += 1;
        Ok(if calls == 1 {
            serde_json::json!({"state":"running"})
        } else {
            serde_json::json!({"state":"failed", "diagnostics":"synthetic-error"})
        })
    })
    .await
    .unwrap();
    assert_eq!(status["diagnostics"], "synthetic-error");
    let timeout = wait_for_terminal(Duration::ZERO, || {
        Ok(serde_json::json!({"state":"running"}))
    })
    .await
    .unwrap_err();
    assert!(timeout.contains("running"));
}
#[tokio::test]
#[ignore = "requires the pinned Windows offline Astro toolchain and an ordinary Windows account"]
async fn real_verified_windows_astro_build_and_local_publication() {
    let tools = PathBuf::from(
        std::env::var_os("ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN").expect(
            "owned directory containing the pinned bun.exe, bun.lock, and plain node_modules",
        ),
    );
    let temp = tempfile::tempdir().unwrap();
    let root = owned_site(temp.path());
    let outside = temp.path().join("outside-private.txt");
    fs::write(&outside, b"a private synthetic value").unwrap();
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    fs::write(root.join(CONFIG_NAME), format!(r#"
import fs from 'node:fs';
import net from 'node:net';
const outside = {};
for (const check of [
    () => fs.readFileSync(outside),
    () => fs.writeFileSync(outside, 'unexpected'),
    () => fs.writeFileSync('../assets/assets/theme.css', 'unexpected'),
    () => fs.writeFileSync('node_modules/astro/.studio-test', 'unexpected')
]) {{
    let refused = false;
    try {{ check(); }} catch (error) {{ refused = error.code === 'EPERM' || error.code === 'EACCES'; }}
    if (!refused) throw new Error('An Astro sandbox access was unexpectedly allowed');
}}
const denied = await new Promise((resolve) => {{
    const socket = net.connect({{ host: '127.0.0.1', port: {port} }});
    socket.once('connect', () => {{ socket.destroy(); resolve(false); }});
    socket.once('error', () => resolve(true));
}});
if (!denied) throw new Error('Astro contacted the owned loopback listener');
export default {{ output: 'static' }};
"#, serde_json::to_string(&crate::process_command::working_directory(&outside)).unwrap())).unwrap();
    let storage = temp.path().join("stage");
    let destination = temp.path().join("publish");
    fs::create_dir(&storage).unwrap();
    fs::create_dir(&destination).unwrap();
    let source = root.join("src/content/blog/entry.md");
    let original = fs::read(&source).unwrap();
    let owner = "owned-astro-test";
    let review = hugo_build::prepare_astro(owner, &root, Some(tools.clone()), None)
        .unwrap()
        .unwrap();
    let data = serde_json::to_value(review).unwrap();
    let confirmation = data["id"].as_str().unwrap();
    assert!(data["dependencies"]["files"]
        .as_u64()
        .is_some_and(|count| count > 10_000));
    assert!(hugo_build::start("different-window", &root, confirmation, &storage).is_err());
    assert_eq!(storage.read_dir().unwrap().count(), 0);
    assert!(hugo_build::start(owner, &root, confirmation, &storage).is_ok());
    assert!(hugo_build::start(owner, &root, confirmation, &storage).is_err());
    let poll = || {
        serde_json::to_value(hugo_build::status(owner, &root).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())
    };
    let ready = match wait_for_terminal(Duration::from_secs(600), &poll).await {
        Ok(status) => status,
        Err(error) => {
            let cancel = hugo_build::cancel(owner, &root, confirmation)
                .and_then(|status| serde_json::to_value(status).map_err(|error| error.to_string()));
            let final_status = wait_for_terminal(Duration::from_secs(60), || {
                serde_json::to_value(
                    hugo_build::status(owner, &root).map_err(|error| error.to_string())?,
                )
                .map_err(|error| error.to_string())
            })
            .await;
            panic!("build did not reach terminal state: {error}; cancel={cancel:?}; final={final_status:?}");
        }
    };
    assert_eq!(ready["state"], "completed", "{ready:#}");
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        io::ErrorKind::WouldBlock
    );
    assert_eq!(fs::read(&outside).unwrap(), b"a private synthetic value");
    let output = hugo_build::output(owner, &root, ready["buildId"].as_str().unwrap()).unwrap();
    assert!(!output.path().join("source").exists());
    assert!(!output.path().join("runtime").exists());
    assert!(!output.path().join("temp").exists());
    assert!(!output.path().join("assets").exists());
    assert!(
        fs::read_to_string(output.path().join("public/entry/index.html"))
            .unwrap()
            .contains("Owned original Markdown.")
    );

    let review = local_publish::prepare_generated(owner, &root, Some(&destination), output.clone())
        .unwrap()
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    local_publish::cancel(owner, &root, review["confirmationId"].as_str().unwrap()).unwrap();
    assert_eq!(destination.read_dir().unwrap().count(), 0);
    let review = local_publish::prepare_generated(owner, &root, Some(&destination), output.clone())
        .unwrap()
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    let profile = tempfile::tempdir().unwrap();
    let receipt = local_publish::confirm(
        owner,
        &root,
        review["confirmationId"].as_str().unwrap(),
        profile.path(),
    )
    .unwrap();
    assert_eq!(serde_json::to_value(receipt).unwrap()["verified"], true);
    for name in ["entry/index.html", "index.html", "assets/theme.css"] {
        assert_eq!(
            fs::read(output.path().join("public").join(name)).unwrap(),
            fs::read(destination.join("blog").join(name)).unwrap()
        );
    }
    assert_eq!(fs::read(&source).unwrap(), original);
    let saved_text = String::from_utf8(original.clone()).unwrap();
    let draft = crate::blog_workspace::site_preview::Draft::inspect(
        &root,
        Some("entry.md"),
        Some(saved_text.replace("Owned original Markdown.", "Unsaved Astro preview proof.")),
        Some(&saved_text),
    )
    .unwrap();
    let review = hugo_build::prepare_astro(owner, &root, Some(tools), Some(draft))
        .unwrap()
        .unwrap();
    let review = serde_json::to_value(review).unwrap();
    hugo_build::start(owner, &root, review["id"].as_str().unwrap(), &storage).unwrap();
    let preview = wait_for_terminal(Duration::from_secs(600), poll)
        .await
        .unwrap();
    assert_eq!(preview["state"], "completed", "{preview:#}");
    assert_eq!(preview["buildId"], ready["buildId"]);
    let preview_id = preview["previewBuildId"].as_str().unwrap();
    assert!(hugo_build::output(owner, &root, preview_id).is_err());
    let preview = hugo_build::preview_output(owner, &root, preview_id).unwrap();
    assert!(
        fs::read_to_string(preview.path().join("public/entry/index.html"))
            .unwrap()
            .contains("Unsaved Astro preview proof.")
    );
    assert_eq!(fs::read(source).unwrap(), original);
    assert!(!root.join("dist").exists());
    hugo_build::detach(owner);
}

#[test]
fn generated_transfer_reaches_review_without_touching_original_site() {
    let root = tempfile::tempdir().unwrap();
    let site = owned_site(root.path());
    let original = fs::read(site.join("src/content/blog/entry.md")).unwrap();
    let stage = tempfile::tempdir_in(root.path().canonicalize().unwrap()).unwrap();
    let stage_root = stage.path().canonicalize().unwrap();
    let generated = stage_root.join("generated");
    let target = stage_root.join("public");
    fs::create_dir(&generated).unwrap();
    fs::create_dir(&target).unwrap();
    fs::write(generated.join("index.html"), "generated homepage").unwrap();
    fs::create_dir(generated.join("assets")).unwrap();
    fs::write(generated.join("assets/theme.css"), "body{} ").unwrap();
    assert_eq!(
        transfer_generated(&generated, &target, || Ok(())).unwrap(),
        2
    );
    let destination = root.path().join("destination");
    fs::create_dir(&destination).unwrap();
    let review =
        local_publish::prepare_generated("test-owner", &site, Some(&destination), Arc::new(stage))
            .unwrap()
            .unwrap();
    let json = serde_json::to_value(review).unwrap();
    assert!(json["confirmationId"].is_string());
    assert_eq!(
        fs::read(site.join("src/content/blog/entry.md")).unwrap(),
        original
    );
    assert!(fs::read_dir(destination).unwrap().next().is_none());
    local_publish::cancel(
        "test-owner",
        &site,
        json["confirmationId"].as_str().unwrap(),
    )
    .unwrap();
}

#[test]
fn generated_transfer_rejects_links_collisions_and_stale_content() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path().canonicalize().unwrap();
    let generated = base.join("generated");
    let target = base.join("public");
    fs::create_dir(&generated).unwrap();
    fs::create_dir(&target).unwrap();
    fs::write(generated.join("index.html"), "original").unwrap();
    fs::write(target.join("index.html"), "untouched").unwrap();
    assert!(transfer_generated(&generated, &target, || Ok(())).is_err());
    assert_eq!(fs::read(target.join("index.html")).unwrap(), b"untouched");
    fs::remove_file(target.join("index.html")).unwrap();
    let other = base.join("outside");
    fs::write(&other, "outside").unwrap();
    fs::hard_link(&other, generated.join("hardlink.txt")).unwrap();
    assert!(transfer_generated(&generated, &target, || Ok(())).is_err());
    fs::remove_file(generated.join("hardlink.txt")).unwrap();
    let calls = std::cell::Cell::new(0);
    assert!(transfer_generated(&generated, &target, || {
        if calls.replace(calls.get() + 1) == 1 {
            fs::write(generated.join("index.html"), "mutated-longer").unwrap();
        }
        Ok(())
    })
    .is_err());
    assert_eq!(calls.get(), 2);
    assert_eq!(fs::read(&other).unwrap(), b"outside");
    if target.join("index.html").exists() {
        fs::remove_file(target.join("index.html")).unwrap();
    }
    fs::write(generated.join("index.html"), "original").unwrap();
    let calls = std::cell::Cell::new(0);
    assert!(transfer_generated(&generated, &target, || {
        if calls.replace(calls.get() + 1) == 1 {
            fs::write(generated.join("index.html"), "mutated!").unwrap();
        }
        Ok(())
    })
    .is_err());
    assert_eq!(calls.get(), 2);
    if target.join("index.html").exists() {
        fs::remove_file(target.join("index.html")).unwrap();
    }
    assert!(transfer_generated(&generated, &target, || Err("blog_build_cancelled")).is_err());
    assert_eq!(fs::read(other).unwrap(), b"outside");
}
