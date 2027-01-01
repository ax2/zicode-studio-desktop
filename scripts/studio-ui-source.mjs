// Read the commit named in each lock, never a developer's current checkout.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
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

// The Blog product runs a different HTML entry from the SDK preview. Following
// useBlogWorkspace alone would pass even if Studio rendered its own editor.
function checkBlogProduct(read, sources) {
  const shell = "standalone/ui/";
  const page = read(shell + "index.html");
  assert.ok(page, "Missing Blog standalone product HTML");
  const { modules } = links(page);
  assert.deepEqual(modules, ["main.tsx"], "Unexpected Blog standalone product entry");
  const product = graph(shell + modules[0], read);
  const component = "src/BlogWorkbench.tsx";
  assert.ok(product.has(shell + "Studio.tsx") && sources[component], "Missing shared BlogWorkbench");
  for (const file of [shell + "Studio.tsx", "src/index.tsx"]) {
    const source = read(file);
    // Check the JSX owner itself, not just the transitive import graph.
    const { code } = transformSync(source, { loader: "tsx", jsxFactory: "studioElement", legalComments: "none" });
    assert.ok(inspectModule(file, source).imports.includes("src/BlogWorkbench") &&
      /\bstudioElement\(BlogWorkbench,/.test(code), `${file} must render the shared BlogWorkbench`);
  }
  const content = graph(component, path => sources[path]);
  for (const file of ["src/BlogLibrary.tsx", "src/BlogWriting.tsx"]) {
    assert.ok(content.has(file), `BlogWorkbench must use ${file}`);
  }
  const style = shell + "studio.css";
  assert.ok(product.has(style), "Blog standalone must load studio.css");
  const css = transformSync(read(style), { loader: "css", legalComments: "none" });
  assert.match(css.code, /@import\s+"\.\.\/\.\.\/blog\.css";/, "Blog standalone must import blog.css");
}

const sharedViews = {
  browser: ["public/native/browser/browser-address-editor.js", "public/native/browser/browser-document-content.js"],
  mail: ["src/MailWorkspaceActions.tsx", "src/MailListActions.tsx"],
  notes: ["src/NotesApp.tsx", "src/NotesSyncTab.tsx"],
  tools: ["src/ToolCenterApp.tsx"],
  "visual-assets": ["src/VisualAssetsApp.tsx"],
};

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
  const preview = graph(mains[0], read);
  const desktop = graph(entry, path => sources[path]);
  const required = ["browser", "mail", "visual-assets"].includes(name) ? [entry, ...sharedViews[name]] : sharedViews[name] ?? [entry];
  for (const view of required) {
    assert.ok(sources[view] && preview.has(view) && desktop.has(view),
      app.repo + " preview and desktop must use the published " + view);
  }
  if (name === "blog") checkBlogProduct(read, sources);
  return checkStyles(name, sources, [...styles, ...preview]);
}

function checkCommit(name, app, repo) {
  const { files, revision, version } = app.verify();
  const paths = new Set(Object.keys(files).map(key => name === "browser" ? app.destination(key) : key));
  // Limit Git itself to the published files and the entrypoints we follow.
  // Filtering only after extraction also buffered every tool's WASM fixtures.
  const inputs = [...paths, "index.html", "dev"];
  if (name === "blog") inputs.push("standalone/ui");
  const bytes = execFileSync("git", ["-C", repo, "--literal-pathspecs", "archive", "--format=zip", revision, "--", ...inputs],
    { maxBuffer: 32 * 1024 * 1024 });
  const archive = unzipSync(bytes, {
    filter: file => paths.has(file.name) || file.name === "index.html" ||
      /^standalone\/ui\/.*\.(html|css|[jt]sx?)$/.test(file.name) || /^dev\/.*\.[jt]sx?$/.test(file.name),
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
