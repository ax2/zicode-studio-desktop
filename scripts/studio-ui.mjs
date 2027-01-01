// Static checks on verified text only. Never import or evaluate a candidate app.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { generate, parse } from "css-tree";
import { buildSync, transformSync } from "esbuild";
import { JSDOM } from "jsdom";
import entries from "./react-feature-entries.cjs";
import { sourceApp } from "./studio-app.mjs";

const scopes = {
  blog: /^blog-/,
  browser: /^(?:browser-|studio-browser$)/,
  mail: /^mail-/,
  notes: /^notes-/,
  tools: /^(?:tool-|manual-tool-|workbench-draft-|directory-resource-|file-digest-|favorite-transfer$)/,
  "visual-assets": /^(?:visual-assets-|visual-contact-|asset-copy-)/,
};

// Gallery components with existing class names outside the visual-assets-* namespace.
const galleryClasses = new Set([
  "visual-import-results", "visual-asset-tag-editor",
  "visual-thumbnail-open", "visual-thumbnail-viewer", "visual-thumbnail-canvas",
  "visual-search-matches", "visual-search-preview",
]);

// Existing shell slots and adjacent status elements. Keep exceptions exact.
// New slots need desktop integration tests before an app release can target them.
const slots = {
  browser: [
    'body[data-active-plugin="com.zicode.browser"] .main .plugin-main-view',
    ".browser-bookmark-copies+[role=status]:empty",
  ],
  mail: [".sidebar:not(.collapsed):has(>.mail-sidebar-divider)"],
  notes: ["body.notes-dragging", "body.notes-dragging .notes-tree-note", "body.notes-dragging .notes-result-item"],
  tools: ['body[data-active-plugin="core.tools"] .sidebar', 'body[data-active-plugin="core.tools"] #sidebar-overlay'],
  "visual-assets": [".visual-assets-library-heading+p"],
};

function appClass(name, part) {
  return part.type === "ClassSelector" &&
    (scopes[name].test(part.name) || (name === "visual-assets" && galleryClasses.has(part.name)));
}

// Only a union of single, app-owned classes can stand in for one class.
// Never infer containment from :has(), :not(), or an arbitrary subtree.
function appClassList(name, part) {
  if (part.type !== "PseudoClassSelector" || part.name.toLowerCase() !== "is") return false;
  const list = part.children?.first;
  return list?.type === "SelectorList" && list.children.size > 0 &&
    [...list.children].every(branch => branch.type === "Selector" && branch.children.size === 1 &&
      appClass(name, branch.children.first));
}

function scoped(name, selector) {
  if (slots[name]?.includes(generate(selector))) return true;
  // A class inside :not() / :has() never establishes scope. An adjacent
  // sibling of the root can be outside the app, unlike a child's sibling.
  let own = false;
  let documentRoot = false;
  for (const part of selector.children) {
    if (part.type === "TypeSelector" && /^(html|body)$/i.test(part.name)) documentRoot = true;
    if (part.type === "PseudoClassSelector" && part.name.toLowerCase() === "root") documentRoot = true;
    if (appClass(name, part) || appClassList(name, part)) own = true;
    if (part.type === "Combinator") {
      if (own && !documentRoot && (part.name === " " || part.name === ">")) return true;
      own = false;
      documentRoot = false;
    }
  }
  return own && !documentRoot;
}

function imports(sheet, path) {
  const paths = [];
  for (const rule of sheet.children) {
    if (rule.type !== "Atrule" || rule.name.toLowerCase() !== "import") continue;
    const url = rule.prelude?.children?.first?.value;
    assert.ok(typeof url === "string" && /^(\.\/)?[\w/-]+\.css$/.test(url) && !url.startsWith("/"),
      `${path} needs a local CSS import`);
    paths.push(posix.join(posix.dirname(path), url));
  }
  return paths;
}

function checkRules(name, path, rules, top = true) {
  for (const rule of rules) {
    if (rule.type === "Comment") continue;
    if (rule.type === "Atrule") {
      const at = rule.name.toLowerCase();
      if (top && at === "import") continue;
      if (["media", "container", "supports"].includes(at) && rule.block) {
        checkRules(name, path, rule.block.children, false);
        continue;
      }
      if (at === "keyframes" && scopes[name].test(rule.prelude?.children?.first?.name)) continue;
      assert.fail(`${path} has an unscoped @${at}`);
    }
    assert.ok(rule.type === "Rule" && rule.prelude.type === "SelectorList", `${path} has an unparsed selector`);
    for (const selector of rule.prelude.children) {
      assert.ok(scoped(name, selector), `${path} escapes ${name} scope: ${generate(selector)}`);
    }
    for (const node of rule.block.children) {
      assert.ok(["Declaration", "Comment"].includes(node.type), `${path} needs a separately scoped selector`);
    }
  }
}

// Paths use the caller's namespace (desktop destinations or child Git paths).
export function checkStyles(name, files, roots) {
  const edges = new Map();
  for (const [path, css] of Object.entries(files)) {
    if (!path.endsWith(".css")) continue;
    // Lower native CSS nesting before checking the effective selectors.
    // This also makes an escaping "& + .sidebar" visible to the scope check.
    const flat = transformSync(css, { loader: "css", supported: { nesting: false }, logLevel: "silent" });
    assert.equal(flat.warnings.length, 0, `${path}: ${flat.warnings[0]?.text}`);
    const sheet = parse(flat.code, { parseValue: false });
    checkRules(name, path, sheet.children);
    edges.set(path, imports(sheet, path));
  }
  const visited = new Set();
  function visit(path, stack) {
    assert.ok(!stack.includes(path), `CSS cycle: ${[...stack, path].join(" -> ")}`);
    if (visited.has(path)) return;
    visited.add(path);
    for (const target of edges.get(path)) {
      assert.ok(edges.has(target), `${path} imports a stylesheet outside the app: ${target}`);
      visit(target, [...stack, path]);
    }
  }
  for (const root of roots) if (edges.has(root)) visit(root, []);
  assert.ok(edges.size, `${name} has no styles`);
  assert.deepEqual([...edges.keys()].filter(path => !visited.has(path)), [], `${name} has unreachable styles`);
  return visited.size;
}

export function links(html) {
  const doc = JSDOM.fragment(html);
  const find = (selector, attr) => [...doc.querySelectorAll(selector)]
    .map(node => node.getAttribute(attr).replace(/^\/|^\.\//, ""));
  return {
    styles: find('link[rel~="stylesheet"][href]:not([disabled])', "href"),
    modules: find('script[type="module"][src]', "src"),
  };
}

export function desktopStyles(html, css) {
  const { styles } = links(html);
  assert.ok(styles.includes("style.bundle.css"), "Missing desktop CSS bundle");
  return [...styles.map(path => `public/${path}`), ...imports(parse(css, { parseValue: false }), "public/style.css")];
}

// esbuild strips types and unused TS imports. Its metadata reports the actual
// runtime imports and exports without resolving modules or executing the code.
export function inspectModule(path, contents) {
  const result = buildSync({
    stdin: { contents, sourcefile: path, loader: posix.extname(path).slice(1) },
    format: "esm", jsx: "automatic", metafile: true, write: false, logLevel: "silent",
  });
  const output = Object.values(result.metafile.outputs)[0];
  return {
    exports: output.exports,
    imports: output.imports.filter(item => ["import-statement", "dynamic-import"].includes(item.kind) && item.path.startsWith("."))
      .map(item => posix.join(posix.dirname(path), item.path)),
  };
}

const exportsByApp = {
  blog: "setupBlogApp", browser: "setupBrowserApp", mail: "setupMailApp",
  notes: "setupNotesApp", tools: "mountToolCenter", "visual-assets": "setupVisualAssetsApp",
};

const dependencies = Object.keys(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).dependencies);
const allowedPackages = new Set([...dependencies, "@zicode/studio-sdk"]);

// Only the two generated, self-contained Milkdown bundles are outside Biome.
// Their text must still match the app package and the locked release commit.
export function checkEditorBundle(source, output) {
  assert.match(source, /^\/\/ @ts-nocheck\n\/\/ Generated from editor\/engine\.ts by bun run editor:build\. Do not edit\.\n\/\*!\n@milkdown\/core\n/);
  const end = source.indexOf("*/");
  assert.ok(end > 0 && source.slice(0, end).includes("The MIT License (MIT)") &&
    source.slice(0, end).includes("Copyright (c)"), "Missing editor license");
  assert.deepEqual(output?.imports, [], "Editor engine must be self-contained");
  assert.deepEqual(output?.exports, ["mount"], "Unexpected editor entrypoint");
}

export function checkImport(name, path, target) {
  if (name === "browser" && target === "../studio-browser-sdk.js") return;
  if (/^\.\/[\w-]+(?:\.[jt]sx?)?$/.test(target)) return;
  const parts = target.split("/");
  const pkg = parts.slice(0, target.startsWith("@") ? 2 : 1).join("/");
  assert.ok(allowedPackages.has(pkg) && !parts.includes("..") && !target.includes("\\"),
    `${path} must use the SDK or an app-local module instead of ${target}`);
}

export function checkDesktopUI(name, files, roots) {
  const app = sourceApp(name);
  const entry = app.destination(app.entry);
  if (name !== "browser") {
    assert.equal(entry, `frontend/src/features/${entries[name === "tools" ? "tool-center" : name]}`);
  }
  const paths = Object.fromEntries(Object.entries(files).map(([path, data]) => [app.destination(path), data]));
  const entryPoints = Object.keys(paths).filter(path =>
    path.startsWith(`${app.ui}/`) && /\.[jt]sx?$/.test(path) && !path.includes(".test."));
  const { metafile } = buildSync({
    entryPoints, write: false, outdir: "ui-check", format: "esm", jsx: "automatic", metafile: true,
  });
  const modules = Object.values(metafile.outputs);
  for (const output of modules) {
    for (const { path } of output.imports) checkImport(name, output.entryPoint, path);
  }
  if (name === "blog" || name === "notes") {
    const path = app.destination("src/visualEngine.ts");
    checkEditorBundle(paths[path], modules.find(output => output.entryPoint === path));
    assert.ok(modules.some(output => output.imports.some(item => item.path === "./visualEngine")),
      "The writing view must load its published engine");
  }
  const main = modules.find(output => output.entryPoint === entry);
  assert.ok(main?.exports.includes(exportsByApp[name]), `${entry} must export ${exportsByApp[name]}`);
  if (name === "tools") assert.ok(main.imports.some(item => item.path === "./ToolCenterApp"), "Missing shared ToolCenterApp");
  return checkStyles(name, paths, roots);
}
