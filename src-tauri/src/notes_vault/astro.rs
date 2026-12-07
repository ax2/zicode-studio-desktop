use super::*;
use std::process::Stdio;
use std::time::{Duration, Instant};

pub(super) fn run_bun_step(
    working_directory: &Path,
    arguments: &[&str],
    log_path: &Path,
    timeout_seconds: u64,
) -> Result<(), NotesError> {
    let parent = log_path
        .parent()
        .ok_or_else(|| NotesError::new("storage_unavailable", "Invalid publish log path"))?;
    fs::create_dir_all(parent)
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot create publish log"))?;
    let stdout = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot write publish log"))?;
    let stderr = stdout
        .try_clone()
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot write publish log"))?;
    let mut command = crate::process_command::new_command(resolve_bun_executable());
    command
        .args(arguments)
        .current_dir(working_directory)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    let mut child = command.spawn().map_err(|_| {
        NotesError::new(
            "runtime_unavailable",
            "Bun is required to build this Astro notebook but was not found",
        )
    })?;
    let deadline = Instant::now() + Duration::from_secs(timeout_seconds);
    loop {
        if let Some(status) = child
            .try_wait()
            .map_err(|_| NotesError::new("build_failed", "Cannot monitor the Astro build"))?
        {
            return if status.success() {
                Ok(())
            } else {
                Err(NotesError::new(
                    "build_failed",
                    "Astro build failed. See .zicode/publish.log in the notebook Vault.",
                ))
            };
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(NotesError::new(
                "build_timeout",
                "Astro build exceeded the five minute limit",
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn resolve_bun_executable() -> PathBuf {
    if let Some(configured) = std::env::var_os("ZICODE_BUN_RUNTIME") {
        let configured = PathBuf::from(configured);
        if configured.is_file() {
            return configured;
        }
    }
    let executable_name = if cfg!(target_os = "windows") {
        "bun.exe"
    } else {
        "bun"
    };
    if let Ok(current) = std::env::current_exe() {
        if let Some(resource_root) = current.parent() {
            let bundled = resource_root.join("bun").join(executable_name);
            if bundled.is_file() {
                return bundled;
            }
        }
    }
    if cfg!(debug_assertions) {
        let bundled = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("bun")
            .join(executable_name);
        if bundled.is_file() {
            return bundled;
        }
    }
    PathBuf::from("bun")
}

pub fn configure_bundled_bun(static_directory: &Path) -> Result<(), String> {
    let executable_name = if cfg!(target_os = "windows") {
        "bun.exe"
    } else {
        "bun"
    };
    let mut candidates = static_directory
        .parent()
        .map(|root| vec![root.join("bun").join(executable_name)])
        .unwrap_or_default();
    if cfg!(debug_assertions) {
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("bun")
                .join(executable_name),
        );
    }
    if let Some(executable) = candidates.into_iter().find(|candidate| candidate.is_file()) {
        std::env::set_var("ZICODE_BUN_RUNTIME", executable);
        return Ok(());
    }
    if cfg!(debug_assertions) {
        Ok(())
    } else {
        Err("Bundled Bun runtime is missing from the application resources".to_string())
    }
}

pub(super) fn create_astro_vault(
    root: &Path,
    descriptor: &NotebookDescriptor,
) -> Result<(), NotesError> {
    if root.exists() {
        return Err(NotesError::new(
            "conflict",
            "Notebook directory already exists",
        ));
    }
    let notes = root.join("src").join("content").join("notes");
    let zicode = root.join(".zicode");
    fs::create_dir_all(&notes)
        .and_then(|_| fs::create_dir_all(root.join("src").join("pages")))
        .and_then(|_| fs::create_dir_all(root.join("src").join("layouts")))
        .and_then(|_| fs::create_dir_all(root.join("public").join("attachments")))
        .and_then(|_| fs::create_dir_all(&zicode))
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot create notebook structure"))?;
    let metadata = VaultMetadata {
        schema_version: VAULT_SCHEMA_VERSION,
        id: descriptor.id.clone(),
        title: descriptor.title.clone(),
        icon: descriptor.icon.clone(),
        parent_id: descriptor.parent_id.clone(),
        created_at: descriptor.created_at.clone(),
        updated_at: descriptor.updated_at.clone(),
    };
    let result = (|| {
        atomic_json_write(&zicode.join("vault.json"), &metadata)?;
        atomic_json_write(
            &zicode.join("index.json"),
            &json!({
                "schemaVersion": VAULT_SCHEMA_VERSION,
                "rebuiltAt": descriptor.created_at,
                "notes": [],
                "invalidFiles": [],
                "orphanAttachmentDirectories": [],
            }),
        )?;
        atomic_write(
            &root.join("package.json"),
            serde_json::to_string_pretty(&json!({
                "name": format!("zicode-notes-{}", descriptor.id),
                "private": true,
                "type": "module",
                "scripts": {
                    "dev": "astro dev",
                    "build": "astro build",
                    "preview": "astro preview"
                },
                "dependencies": { "astro": "5.13.5" }
            }))
            .map_err(|_| NotesError::new("serialization_failed", "Cannot encode package metadata"))?
            .as_bytes(),
        )?;
        atomic_write(
            &root.join("astro.config.mjs"),
            b"import { defineConfig } from \"astro/config\";\n\nexport default defineConfig({});\n",
        )?;
        atomic_write(
            &root.join("src").join("content.config.ts"),
            br#"import { defineCollection, z } from "astro:content";

const notes = defineCollection({
  type: "content",
  schema: z.object({
    id: z.string(),
    title: z.string(),
    icon: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
    tags: z.array(z.string()).default([]),
    source: z.object({
      url: z.string().url(),
      capturedAt: z.string(),
      contentHash: z.string(),
      documentRevision: z.string().optional(),
      author: z.string().optional(),
      publishedAt: z.string().optional(),
    }).optional(),
  }),
});

export const collections = { notes };
"#,
        )?;
        atomic_write(
            &root.join("src").join("layouts").join("NoteLayout.astro"),
            br#"---
const { title, description = "", tags = [] } = Astro.props;
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width" />
    <meta name="description" content={description} />
    <title>{title}</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <main>
      <nav><a href="/">All notes</a></nav>
      <article>
        <h1>{title}</h1>
        {tags.length > 0 && <p class="tags">{tags.join(" / ")}</p>}
        <slot />
      </article>
    </main>
  </body>
</html>
"#,
        )?;
        atomic_write(
            &root.join("src").join("pages").join("index.astro"),
            br#"---
import { getCollection } from "astro:content";
import NoteLayout from "../layouts/NoteLayout.astro";
const notes = (await getCollection("notes")).sort((a, b) => b.data.updatedAt.localeCompare(a.data.updatedAt));
---
<NoteLayout title="Notes" description="Published from ZiCode Notes">
  <ul class="note-list">
    {notes.map((note) => <li><a href={`/notes/${note.id}/`}>{note.data.title}</a><time>{note.data.updatedAt}</time></li>)}
  </ul>
</NoteLayout>
"#,
        )?;
        atomic_write(
            &root
                .join("src")
                .join("pages")
                .join("notes")
                .join("[...id].astro"),
            br#"---
import { getCollection, render } from "astro:content";
import NoteLayout from "../../layouts/NoteLayout.astro";
export async function getStaticPaths() {
  const notes = await getCollection("notes");
  return notes.map((note) => ({ params: { id: note.id }, props: { note } }));
}
const { note } = Astro.props;
const { Content } = await render(note);
---
<NoteLayout title={note.data.title} tags={note.data.tags}>
  <Content />
</NoteLayout>
"#,
        )?;
        atomic_write(
            &root.join("public").join("styles.css"),
            br#":root { color-scheme: light dark; font-family: Inter, system-ui, sans-serif; }
body { margin: 0; line-height: 1.65; }
main { width: min(760px, calc(100% - 32px)); margin: 48px auto; }
nav { margin-bottom: 32px; }
a { color: #4f7cff; }
.note-list { display: grid; gap: 12px; padding: 0; list-style: none; }
.note-list li { display: flex; justify-content: space-between; gap: 16px; }
time, .tags { opacity: .65; }
pre { overflow: auto; padding: 16px; border-radius: 8px; background: #111827; color: #f9fafb; }
img { max-width: 100%; height: auto; }
"#,
        )
    })();
    if let Err(error) = result {
        let _ = fs::remove_dir_all(root);
        return Err(error);
    }
    Ok(())
}
