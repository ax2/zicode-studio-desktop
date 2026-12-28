// Read the commit named in each lock, never a developer's current checkout.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { appNames, sourceApp } from "./studio-app.mjs";
import { checkStyles, inspectModule, links } from "./studio-ui.mjs";

// Follow runtime imports inside the archive. An adapter may wrap the shared
// view without pulling desktop initialization into the independent bundle.
function graph(entry, read) {
  const visited = new Set();
  function visit(path) {
    if (visited.has(path)) return;
    visited.add(path);
    if (path.endsWith(".css")) return;
    for (const target of inspectModule(path, read(path)).imports) {
      const candidates = [target, ...[".ts", ".tsx", ".js", "/index.ts", "/index.tsx"].map(ext => target + ext)];
      const local = candidates.find(file => read(file) !== undefined);
      if (local) visit(local);
    }
  }
  visit(entry);
  return visited;
}

export function comparePreview(name, files, read) {
  const app = sourceApp(name);
  const sources = {};
  for (const [key, text] of Object.entries(files)) {
    const path = name === "browser" ? app.destination(key) : key;
    assert.ok(read(path) === text, `${app.repo} source differs from release: ${path}`);
    sources[path] = text;
  }
  const { styles, modules } = links(read("index.html"));
  const mains = modules.filter(path => /^dev\/main\.[jt]sx?$/.test(path));
  assert.equal(mains.length, 1, `${app.repo} needs one preview entry`);
  const entry = name === "browser" ? app.destination(app.entry) : app.entry;
  const view = { notes: "src/NotesApp.tsx", tools: "src/ToolCenterApp.tsx" }[name] ?? entry;
  const preview = graph(mains[0], read);
  assert.ok(sources[view] && preview.has(view) && (entry === view || graph(entry, path => sources[path]).has(view)),
    `${app.repo} preview and desktop must use the published ${view}`);
  return checkStyles(name, sources, [...styles, ...preview]);
}

function checkCommit(name, app, repo) {
  const { files, revision, version } = app.verify();
  const bytes = execFileSync("git", ["-C", repo, "archive", "--format=zip", revision], { maxBuffer: 32 * 1024 * 1024 });
  const paths = new Set(Object.keys(files).map(key => name === "browser" ? app.destination(key) : key));
  const archive = unzipSync(bytes, {
    filter: file => paths.has(file.name) || file.name === "index.html" || /^dev\/.*\.[jt]sx?$/.test(file.name),
  });
  const text = Object.fromEntries(Object.entries(archive).map(([path, data]) =>
    [path, strFromU8(data).replaceAll("\r\n", "\n")]));
  const count = comparePreview(name, files, path => text[path]);
  console.log(app.repo, version, revision, Object.keys(files).length, "matching files,", count, "preview styles");
}

function checkChanged(name, app) {
  const base = process.env.BASE;
  assert.match(base ?? "", /^[a-f0-9]{40}$/);
  const before = app.pins(execFileSync("git", ["show", `${base}:${app.lock}`], { encoding: "utf8" }));
  const pin = app.pins();
  if (before.sha256 === pin.sha256) return;

  // Fetch only a changed pin from a fixed public repository. No checkout,
  // dependency installation, access token or execution of upstream scripts.
  const repo = mkdtempSync(join(tmpdir(), "studio-ui-"));
  try {
    execFileSync("git", ["init", "--bare", "--quiet", repo]);
    execFileSync("git", ["-C", repo, "fetch", "--no-tags", "--depth=1", "--quiet",
      `https://github.com/${app.repo}.git`, pin.revision],
    { timeout: 90000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    checkCommit(name, app, repo);
  } finally {
    rmSync(repo, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const arg = process.argv[2];
  assert.ok(arg, "Pass the directory containing the six repositories, or --changed with BASE set");
  for (const name of appNames) {
    const app = sourceApp(name);
    if (arg === "--changed") checkChanged(name, app);
    else checkCommit(name, app, join(arg, app.repo.split("/")[1]));
  }
}
