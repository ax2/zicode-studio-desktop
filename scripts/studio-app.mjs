import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

const root = resolve(fileURLToPath(new URL("../", import.meta.url)));
function read(path) {
  return readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
}
function assert(ok, reason) {
  if (!ok) throw Error(reason);
}
function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
// App packages declare the stable host contract. Upgrades can inspect it before restoring any source.
const sdk = JSON.parse(read("studio-sdk.lock.json")).contract;
assert(sdk === "1.0.0", "Unsupported Studio SDK contract");
const layouts = {
  tools: new Map([
    ["tool-center.css", "public/native/plugins/tool-center.css"],
    ["zh-CN.js", "public/locales/zh-CN/tools.js"],
  ]),
  browser: new Map([
    ["zh-CN.js", "public/locales/zh-CN/browser.js"],
    ...["bookmarks.rs", "bookmarks_tests.rs", "history.rs", "history_tests.rs", "capture.js", "reader.js", "image_identity.js"]
      .map(file => ["native/" + file, "src-tauri/src/browser/" + file]),
  ]),
  blog: new Map([
    ["blog.css", "public/native/plugins/blog-app.css"],
    ["zh-CN.js", "public/locales/zh-CN/blog.js"],
    ...["assets", "catalog", "homepage", "image_usage", "site"].map(name =>
      ["native/src/" + name + ".rs", "src-tauri/src/blog_workspace/" + name + ".rs"]),
  ]),
  "visual-assets": new Map([
    ["visual-assets.css", "public/native/visual-assets/visual-assets.css"],
    ["creation-home.css", "public/native/visual-assets/creation-home.css"],
    ["zh-CN.js", "public/locales/zh-CN/visual-assets.js"],
    ...["catalog", "catalog_tests", "collections", "collections_tests", "duplicates", "duplicates_tests",
      "name_search", "name_search_tests", "semantic_search", "tags", "tags_tests", "tags/local_preview", "tags/vision"]
      .map(name => ["native/src/" + name + ".rs", "src-tauri/src/visual_assets/" + name + ".rs"]),
  ]),
  notes: new Map([
    ["notes-app.css", "public/native/plugins/notes-app.css"],
    ["notes-list-layout.css", "public/native/plugins/notes-list-layout.css"],
    ["zh-CN.js", "public/locales/zh-CN/notes.js"],
    ...["models", "note_file", "move_history", "validation"].map(name =>
      ["native/src/" + name + ".rs", "src-tauri/src/notes_vault/" + name + ".rs"]),
  ]),
  mail: new Map([
    ["mail-app.css", "public/native/plugins/mail-app.css"],
    ["mail-search.css", "public/native/plugins/mail-search.css"],
    ["zh-CN.js", "public/locales/zh-CN/mail.js"],
    ...["accounts", "drafts", "preferences", "pane_preferences", "signatures"].map(name =>
      ["native/src/" + name + ".rs", "src-tauri/src/mail_local/" + name + ".rs"]),
    ...["directory_preferences.rs", "draft_attachments.sql"].map(name =>
      ["native/src/" + name, "src-tauri/mail-alibaba/src/" + name]),
  ]),
};

export const appNames = Object.keys(layouts).sort();

export function sourceApp(name) {
  assert(Object.hasOwn(layouts, name), "Unknown Studio app");
  const fixed = layouts[name];
  const repo = name === "tools" ? "ax2/zicode-tools" : "ax2/zicode-studio-" + name;
  const lock = "studio-" + name + ".lock.json";
  const feature = { "visual-assets": "visualAssets", tools: "toolCenter" }[name] ?? name;
  const ui = name === "browser" ? "public/native/browser" : "frontend/src/features/" + feature;
  const entry = name === "browser" ? "src/browser-app.js" :
    ["notes", "visual-assets", "tools"].includes(name) ? "src/index.ts" : "src/index.tsx";
  const required = [entry, ...fixed.keys()];
  if (name === "tools") required.push("src/ToolCenterApp.tsx", "src/QuickToolLinks.tsx");

  function destination(path) {
    if (fixed.has(path)) return fixed.get(path);
    if (name === "browser") {
      assert(/^src\/browser-[a-z0-9]+(?:-[a-z0-9]+)*(?:\.test\.js|\.js|\.css)$/.test(path),
        "Unexpected browser path: " + path);
      return ui + "/" + path.slice(4);
    }
    const notesFixture = name === "notes" && /^src\/notes-sync-[a-z-]+\.fixture\.ts$/.test(path);
    assert(notesFixture || /^src\/[a-zA-Z][\w-]*(?:\.test)?\.tsx?$/.test(path), "Unexpected " + name + " path: " + path);
    return ui + "/" + path.slice(4);
  }
  function checkVersion(version) {
    assert(typeof version === "string" && semver.valid(version) === version &&
      !semver.prerelease(version), "Expected a stable X.Y.Z release");
  }
  function serialize({ format, id, version, sdk, revision, files }) {
    return JSON.stringify({ format, id, version, sdk, revision, files }) + "\n";
  }
  function validate(app) {
    checkVersion(app.version);
    assert(app.format === 1 && app.id === "com.zicode." + name && app.sdk === sdk, "Incompatible app or SDK");
    assert(/^[a-f0-9]{40}$/.test(app.revision), "Invalid source revision");
    const paths = Object.keys(app.files);
    assert(paths.length <= 500 && required.every(key => paths.includes(key)), "Incomplete app package");
    const seen = new Set();
    for (const path of paths) {
      const name = destination(path).toLowerCase();
      assert(!seen.has(name) && typeof app.files[path] === "string" &&
        !/[\r\0]/.test(app.files[path]), "Duplicate path or non-text source: " + path);
      seen.add(name);
    }
  }

  function pins(text = read(lock)) {
    const pin = JSON.parse(text);
    checkVersion(pin.version);
    assert(pin.format === 1 && pin.id === "com.zicode." + name && pin.sdk === sdk &&
      /^[a-f0-9]{40}$/.test(pin.revision) && /^[a-f0-9]{64}$/.test(pin.sha256) &&
      Object.keys(pin).length === 6, "Invalid Studio app lock: " + name);
    return pin;
  }

  function verify() {
    const { sha256, ...meta } = pins();
    const paths = [...fixed.keys(), ...readdirSync(resolve(root, ui)).map(name => "src/" + name)].sort();
    const files = Object.fromEntries(paths.map(path => [path, read(destination(path))]));
    const app = { ...meta, files };
    validate(app);
    assert(hash(serialize(app)) === sha256, "App snapshot changed. Edit the upstream app and import a release.");
    return app;
  }

  function decode(bytes, digest) {
    assert(bytes.length < 8 * 1024 * 1024 && hash(bytes) === digest, "App release digest mismatch");
    const app = JSON.parse(bytes);
    validate(app);
    assert(serialize(app) === bytes.toString() && Object.keys(app.files).join() ===
      Object.keys(app.files).sort().join(), "Noncanonical app package");
    return app;
  }

  function github(path) {
    return JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/" + path], { encoding: "utf8" }));
  }
  function download(version) {
    if (version) checkVersion(version);
    const release = github(version ? "releases/tags/v" + version : "releases/latest");
    const asset = release.assets.find(entry => entry.name === "studio-" + name + ".json");
    assert(!release.draft && !release.prerelease && asset?.size < 8 * 1024 * 1024 &&
      /^sha256:[0-9a-f]{64}$/.test(asset.digest), "No verified source asset");
    const bytes = execFileSync("gh", ["api", "repos/" + repo + "/releases/assets/" + asset.id,
      "-H", "Accept: application/octet-stream"], { maxBuffer: 8 * 1024 * 1024 });
    const app = decode(bytes, asset.digest.slice(7));
    assert(release.tag_name === "v" + app.version && (!version || app.version === version) &&
      execFileSync("gh", ["api", "repos/" + repo + "/commits/" + release.tag_name,
        "-H", "Accept: application/vnd.github.sha"], { encoding: "utf8" }).trim() === app.revision, "App tag or revision mismatch");
    return app;
  }

  const cache = resolve(root, ".cache/studio-apps");
  const receipt = resolve(cache, name + ".sha256");
  const blob = digest => resolve(cache, digest + ".json");

  function downloadPinned(pin) {
    const { sha256, version } = pin;
    const path = blob(sha256);
    const cached = existsSync(path);
    const bytes = cached ? readFileSync(path) : execFileSync(process.platform === "win32" ? "curl.exe" : "curl", [
      "-q", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
      "--max-time", "90", "--retry", "2", "--max-filesize", "8388608",
      "https://github.com/" + repo + "/releases/download/v" + version + "/studio-" + name + ".json",
    ], { maxBuffer: 8 * 1024 * 1024 });
    const app = decode(bytes, sha256);
    assert(app.version === version && app.revision === pin.revision, "Lock does not match release: " + name);
    if (!cached) {
      mkdirSync(cache, { recursive: true });
      writeFileSync(path, bytes, { flag: "wx" });
    }
    return app;
  }

  function restore() {
    const pin = pins();
    const next = downloadPinned(pin);
    const last = existsSync(receipt) ? readFileSync(receipt, "utf8").trim() : null;
    assert(!last || /^[a-f0-9]{64}$/.test(last), "Invalid cache receipt");
    const old = last && existsSync(blob(last)) ? decode(readFileSync(blob(last)), last).files : {};
    const changes = [];
    for (const key of new Set([...Object.keys(old), ...Object.keys(next.files)])) {
      const path = resolve(root, destination(key));
      for (let dir = dirname(path); dir !== root; dir = dirname(dir)) {
        assert(dir !== dirname(dir) && !lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink(), "Unexpected symlink: " + dir);
      }
      const info = lstatSync(path, { throwIfNoEntry: false });
      assert(!info || (info.isFile() && info.nlink === 1), "Unexpected file: " + path);
      const actual = info ? read(destination(key)) : undefined;
      if (actual === next.files[key]) continue;
      assert(!info || actual === old[key], "Local changes in " + path + ". Save them in the independent repository first.");
      changes.push([path, next.files[key]]);
    }
    for (const [path, data] of changes) {
      if (data === undefined) unlinkSync(path);
      else {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, data);
      }
    }
    verify();
    writeFileSync(receipt, pin.sha256 + "\n");
    console.log("Restored Studio", name, pin.version);
  }

  function latest(version, expectedDigest) {
    const current = pins();
    const { files, ...meta } = download(version);
    const sha256 = hash(serialize({ ...meta, files }));
    if (expectedDigest) assert(expectedDigest === sha256, "Release changed since verification");
    if (meta.version === current.version) {
      assert(current.sha256 === sha256 && current.revision === meta.revision, "Published version was replaced");
      return null;
    }
    assert(semver.gt(meta.version, current.version), "Refusing downgrade. Revert the integration commit instead.");
    return { ...meta, sha256 };
  }

  function main([command, version, expectedDigest]) {
    if (command === "restore") return restore();
    if (command === "verify") return console.log("Verified Studio", name, verify().version);
    assert(command === "update" || command === "check", "Use restore, verify, check or update [X.Y.Z]");
    const next = latest(version, expectedDigest);
    if (!next) return console.log("Already current:", pins().version);
    console.log(pins().version, "->", next.version, next.sha256);
    if (command === "update") {
      const previous = read(lock);
      writeFileSync(resolve(root, lock), JSON.stringify(next, null, 2) + "\n");
      try { restore(); }
      catch (error) { writeFileSync(resolve(root, lock), previous); throw error; }
    }
  }
  return { main, verify, decode, latest, repo, lock, pins, downloadPinned, destination, ui, fixed, entry };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, target, ...args] = process.argv.slice(2);
  // Keep the original version-only Blog command and per-app workflows working.
  if (Object.hasOwn(layouts, target)) sourceApp(target).main([command, ...args]);
  else if (["verify", "restore"].includes(command) && !target) {
    for (const name of Object.keys(layouts)) sourceApp(name).main([command]);
  } else sourceApp("blog").main([command, target, ...args]);
}
