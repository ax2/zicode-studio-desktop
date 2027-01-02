import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { appNames, sourceApp } from "./studio-app.mjs";
import { checkDesktopUI, checkEditorBundle, checkImport, checkStyles, desktopStyles, inspectModule, links } from "./studio-ui.mjs";
import { comparePreview } from "./studio-ui-source.mjs";

const read = path => readFileSync(path, "utf8");
const roots = desktopStyles(read("public/index.html"), read("public/style.css"));
for (const name of appNames) {
  test(`${name} uses its published desktop entry, isolated modules and reachable styles`, t => {
    const release = sourceApp(name).verify();
    const count = checkDesktopUI(name, release.files, roots);
    t.diagnostic(`${name} ${release.version} · ${count} stylesheets`);
  });
}

test("only the identified self-contained editor bundles can use the generated paths", () => {
  const paths = JSON.parse(read("biome.json")).files.includes.filter(item => item.includes("visualEngine"));
  assert.deepEqual(paths, ["!frontend/src/features/blog/visualEngine.ts", "!frontend/src/features/notes/visualEngine.ts"]);
  const source = sourceApp("notes").verify().files["src/visualEngine.ts"];
  const api = { imports: [], exports: ["mount"] };
  checkEditorBundle(source, api);
  assert.throws(() => checkEditorBundle("export function mount() {}", api));
  assert.throws(() => checkEditorBundle(source.replace("The MIT License (MIT)", "*/"), api), /license/);
  assert.throws(() => checkEditorBundle(source, { ...api, imports: [{ path: "node:fs" }] }), /self-contained/);
  assert.throws(() => checkEditorBundle(source, { ...api, exports: ["mount", "init"] }), /entrypoint/);
});

test("desktop startup loads all six app modules, including lazy imports through the shell", () => {
  const loaded = new Set(links(read("public/index.html")).modules);
  for (const file of ["bootstrap-entry.js", "native/app.js", "native/plugins/plugin-shell.js",
    "native/visual-assets/visual-assets-loader.js"]) {
    assert.ok(loaded.has(file), file);
    for (const path of inspectModule(file, read(`public/${file}`)).imports) loaded.add(path);
  }
  for (const name of appNames) {
    const path = name === "browser" ? "native/browser/browser-app.js" :
      `native/react/${name === "tools" ? "tool-center" : name}.js`;
    assert.ok(loaded.has(path), path);
  }
});

test("the upgrade gate runs UI and localization checks and covers changes to the desktop entrypoints", () => {
  const workflow = parse(read(".github/workflows/studio-app-checks.yml"));
  for (const path of ["public/style.css", "public/index.html", "public/bootstrap-entry.js", "public/native/app.js",
    "scripts/react-feature-entries.cjs", "scripts/build-react.js", "scripts/bundle-css.js", "bun.lock",
    "frontend/src/studio-sdk.ts", "biome.json", "public/locales/zh-CN/index.js",
    "frontend/src/features/settings/NotesSyncHost.test.tsx", "frontend/src/features/idphoto/**"]) {
    assert.ok(workflow.on.pull_request.paths.includes(path), path);
  }
  const steps = workflow.jobs.validate.steps;
  const integration = steps.find(step => step.name === "Exercise restored apps and desktop integration");
  assert.ok(integration && !integration.if && !integration["continue-on-error"]);
  const args = integration.run.split(/\s+/);
  for (const selector of ["frontend/src/features/idphoto/", "public/native/plugins/tool-application-open.test.js",
    "public/native/plugins/plugin-shell.test.js"]) {
    assert.ok(args.includes(selector), selector);
  }
  for (const run of ["node --test scripts/studio-ui.test.mjs", "node scripts/studio-ui-source.mjs --changed", "bun run check:design",
    "node node_modules/vitest/vitest.mjs run public/i18n-coverage.test.js",
    "node node_modules/vitest/vitest.mjs run frontend/src/features/settings/NotesSyncHost.test.tsx"]) {
    const step = steps.find(step => step.run === run);
    assert.ok(step && !step.if && !step["continue-on-error"], run);
  }
});

test("an :is() root needs app classes in every branch, and gallery exceptions are exact", () => {
  const notes = css => checkStyles("notes", { "notes.css": css }, ["notes.css"]);
  notes(":is(.notes-preview, .notes-writing-body) ol:has(> li.notes-wide-step) {}");
  for (const selector of [
    ":is(.notes-preview, .sidebar)", ":is(body.notes-preview, .notes-root)",
    ":is(.notes-preview, .notes-root + .sidebar)", ":is(.notes-preview, :not(.notes-root))",
    ":is(.notes-preview, .notes-writing-body) ~ main", "html:is(.notes-preview)",
    "body:has(:is(.notes-preview, .notes-writing-body))",
  ]) assert.throws(() => notes(selector + " {}"), /scope/, selector);
  const gallery = css => checkStyles("visual-assets", { "gallery.css": css }, ["gallery.css"]);
  gallery(".visual-search-matches li, .visual-search-preview img {}");
  assert.throws(() => gallery(".visual-search-preview-all {}"), /scope/);
  assert.throws(() => gallery(".visual-search-matches + .sidebar {}"), /scope/);
  assert.throws(() => notes(".visual-search-preview {}"), /scope/);
});

test("a shell selector cannot hide inside a selector list, condition, pseudo-class or sibling", () => {
  const check = css => checkStyles("blog", { "blog.css": css }, ["blog.css"]);
  check("html[lang=zh] .blog-view > button, .blog-view :is(p, a) {}");
  check(".blog-workspace { * { box-sizing: border-box } h1, h2 { color: inherit } }");
  check("@media (width < 30rem) { .blog-view li + li {} } @keyframes blog-enter { to { opacity: 1 } }");
  for (const css of [
    ".blog-view, .sidebar {}", "@container card (width > 10px) { button {} }",
    "body:has(.blog-view) {}", ":not(.blog-view) {}", ".blog-view + .sidebar {}",
    ".blog-item ~ .mail-list {}", "body.blog-view {}", "html:root {}", "* {}",
    ".blog-workspace { & + .sidebar { display: none } }",
    ".mail-list {}", "@keyframes fade { to { opacity: 0 } }", "@font-face { font-family: shell }",
  ]) assert.throws(() => check(css), /scope|unscoped/, css);
  const tools = css => checkStyles("tools", { "tool-center.css": css }, ["tool-center.css"]);
  tools('body[data-active-plugin="core.tools"] .sidebar {}');
  assert.throws(() => tools('body[data-active-plugin="core.tools"] .sidebar * {}'), /scope/);
});

test("gallery controls own their descendants but cannot style the shell or other apps", () => {
  const check = css => checkStyles("visual-assets", { "visual-assets.css": css }, ["visual-assets.css"]);
  check(".visual-import-results .ui-toolbar, .visual-asset-tag-editor [role=status] {}");
  check(".visual-thumbnail-open img, .visual-thumbnail-viewer::backdrop, .visual-thumbnail-canvas img {}");
  for (const css of [
    ".visual-sidebar {}", ".visual-import-results-global {}", ".visual-thumbnail-viewer + .sidebar {}",
    ".visual-thumbnail-open, .mail-sidebar {}", "body:has(.visual-asset-tag-editor) {}",
    "@keyframes visual-thumbnail-open { to { opacity: 0 } }",
  ]) assert.throws(() => check(css), /scope/, css);
  assert.throws(() => checkStyles("notes", { "notes.css": ".visual-import-results {}" }, ["notes.css"]), /scope/);
});

test("every stylesheet must load from an entry without cycles or imports from outside the app", () => {
  const check = css => checkStyles("mail", { "mail.css": css, "search.css": ".mail-search {}" }, ["mail.css"]);
  assert.equal(check('@import url("./search.css");'), 2);
  assert.throws(() => check("/* @import './search.css'; */"), /unreachable/);
  assert.throws(() => check('@import "mail.css";'), /cycle/);
  assert.throws(() => check('@import "other.css";'), /outside/);
  assert.throws(() => check('@import url("https://example.invalid/app.css");'), /local CSS/);
  assert.throws(() => desktopStyles("<!-- <link rel=stylesheet href=style.bundle.css> -->", ""), /bundle/);
});

test("published modules use local components and declared dependencies, including the SDK adapters", () => {
  for (const path of ["./Editor", "react/jsx-runtime", "@zicode/studio-sdk"]) checkImport("notes", "entry", path);
  checkImport("browser", "entry", "../studio-browser-sdk.js");
  for (const path of ["../mail/index", "./../dev/mock", "../studio-browser-sdk.js", "@tauri-apps/api/core",
    "@zicode/studio-sdk/../desktop", "/shell", "node:fs"]) {
    assert.throws(() => checkImport("notes", "entry", path), /SDK/, path);
  }
});

test("a lightweight adapter can share the real view without importing the desktop bootstrap", () => {
  const files = {
    "src/index.ts": 'export { setupNotesApp } from "./notes-view";',
    "src/notes-view.ts": 'export { setupNotesApp } from "./NotesApp";',
    "src/NotesApp.tsx": 'export function setupNotesApp() { return import("./NotesSyncTab"); }',
    "src/NotesSyncTab.tsx": "export function NotesSyncTab() {}",
    "notes-app.css": ".notes-editor {}",
  };
  const preview = {
    ...files,
    "index.html": '<link rel="stylesheet" href="/notes-app.css"><script type="module" src="/dev/main.ts"></script>',
    "dev/main.ts": 'import { setupNotesApp } from "../src/notes-view"; setupNotesApp();',
  };
  assert.equal(comparePreview("notes", files, path => preview[path]), 1);
  const detached = { ...files, "src/NotesApp.tsx": "export function setupNotesApp() {}" };
  assert.throws(() => comparePreview("notes", detached, path => detached[path] ?? preview[path]), /NotesSyncTab/);
  files["src/index.ts"] = "export function setupNotesApp() {}";
  assert.throws(() => comparePreview("notes", files, path => files[path] ?? preview[path]), /published/);
});

test("an independent shell cannot replace the published module or omit its stylesheet", () => {
  const files = {
    "src/index.tsx": 'import { BlogWorkbench } from "./BlogWorkbench"; export function setupBlogApp() { return <BlogWorkbench />; }',
    "src/BlogWorkbench.tsx": 'import "./BlogLibrary"; import "./BlogWriting"; export function BlogWorkbench() {}',
    "src/BlogLibrary.tsx": "export function Library() {}",
    "src/BlogWriting.tsx": "export function Editor() {}",
    "blog.css": ".blog-view {}",
  };
  const preview = {
    ...files,
    "standalone/ui/index.html": '<script type="module" src="./main.tsx"></script>',
    "standalone/ui/main.tsx": 'import "./Studio"; import "./studio.css";',
    "standalone/ui/Studio.tsx": 'import { BlogWorkbench } from "../../src/BlogWorkbench"; export function Studio() { return <BlogWorkbench />; }',
    "standalone/ui/studio.css": '@import "../../blog.css";',
    "index.html": '<script type="module" src="/dev/main.ts"></script>',
    "dev/main.ts": 'import "../blog.css"; import { setupBlogApp } from "../src"; setupBlogApp();',
  };
  const check = overrides => comparePreview("blog", files, path => ({ ...preview, ...overrides })[path]);
  assert.equal(check({}), 1);
  assert.throws(() => check({ "standalone/ui/index.html": "" }), /product HTML/);
  assert.throws(() => check({ "standalone/ui/Studio.tsx":
    'import "../../src"; export function Studio() { return <textarea />; }' }), /render the shared/);
  assert.throws(() => check({ "standalone/ui/studio.css": '/* @import "../../blog.css"; */' }), /import blog.css/);
  assert.equal(check({
    "dev/main.ts": 'import "./adapter";',
    "dev/adapter.ts": `${preview["dev/main.ts"]}import "./main";`,
  }), 1);
  assert.throws(() => check({ "src/index.tsx": "/* different source */" }), /differs/);
  assert.throws(() => check({ "dev/main.ts": 'import "./fake"; // import "../src"' }), /published/);
  assert.throws(() => check({ "dev/main.ts": 'import type { A } from "../src";' }), /published/);
  assert.throws(() => check({ "dev/main.ts": 'import { setupBlogApp } from "../src"; setupBlogApp();' }), /unreachable/);
});
