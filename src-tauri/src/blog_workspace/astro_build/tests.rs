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
    let review = hugo_build::prepare_astro(owner, &root, Some(tools))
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
    let ready = tokio::time::timeout(Duration::from_secs(120), async {
        loop {
            let status = serde_json::to_value(hugo_build::status(owner, &root).unwrap()).unwrap();
            if matches!(
                status["state"].as_str(),
                Some("completed" | "failed" | "cancelled")
            ) {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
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
    let receipt =
        local_publish::confirm(owner, &root, review["confirmationId"].as_str().unwrap()).unwrap();
    assert_eq!(serde_json::to_value(receipt).unwrap()["verified"], true);
    for name in ["entry/index.html", "index.html", "assets/theme.css"] {
        assert_eq!(
            fs::read(output.path().join("public").join(name)).unwrap(),
            fs::read(destination.join("blog").join(name)).unwrap()
        );
    }
    assert_eq!(fs::read(source).unwrap(), original);
    assert!(!root.join("dist").exists());
    hugo_build::detach(owner);
}
