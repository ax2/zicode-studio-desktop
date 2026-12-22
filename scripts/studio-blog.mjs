import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = "ax2/zicode-studio-blog";
const lock = "studio-blog.lock.json";
const sdk = JSON.parse(read("packages/studio-sdk/package.json")).version;
const ui = "frontend/src/features/blog";
const fixed = new Map([
  ["blog.css", "public/native/plugins/blog-app.css"],
  ["zh-CN.js", "public/locales/zh-CN/blog.js"],
  ...["assets", "catalog", "homepage", "image_usage", "site"].map(name =>
    ["native/src/" + name + ".rs", "src-tauri/src/blog_workspace/" + name + ".rs"]),
]);
function read(path) {
  return readFileSync(resolve(root, path), "utf8").replaceAll("\r\n", "\n");
}
function assert(ok, reason) {
  if (!ok) throw Error(reason);
}
function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function destination(path) {
  if (fixed.has(path)) return fixed.get(path);
  assert(/^src\/[a-zA-Z][\w-]*(?:\.test)?\.tsx?$/.test(path), "Unexpected blog path: " + path);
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
  assert(app.format === 1 && app.id === "com.zicode.blog" && app.sdk === sdk, "Incompatible app or SDK");
  assert(/^[a-f0-9]{40}$/.test(app.revision), "Invalid source revision");
  const paths = Object.keys(app.files);
  assert(paths.length <= 500 && paths.includes("src/index.tsx") &&
    [...fixed.keys()].every(key => paths.includes(key)), "Incomplete blog package");
  const seen = new Set();
  for (const path of paths) {
    const name = destination(path).toLowerCase();
    assert(!seen.has(name) && typeof app.files[path] === "string" &&
      !/[\r\0]/.test(app.files[path]), "Duplicate path or non-text source: " + path);
    seen.add(name);
  }
}

export function verify() {
  const { sha256, ...meta } = JSON.parse(read(lock));
  const paths = [...fixed.keys(), ...readdirSync(resolve(root, ui)).map(name => "src/" + name)].sort();
  const files = Object.fromEntries(paths.map(path => [path, read(destination(path))]));
  const app = { ...meta, files };
  validate(app);
  assert(hash(serialize(app)) === sha256, "Blog snapshot changed. Edit the upstream app and import a release.");
  return app;
}

export function decode(bytes, digest) {
  assert(bytes.length < 8 * 1024 * 1024 && hash(bytes) === digest, "Blog release digest mismatch");
  const app = JSON.parse(bytes);
  validate(app);
  assert(serialize(app) === bytes.toString() && Object.keys(app.files).join() ===
    Object.keys(app.files).sort().join(), "Noncanonical blog package");
  return app;
}

function github(path) {
  return JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/" + path], { encoding: "utf8" }));
}
function download(version) {
  if (version) checkVersion(version);
  const release = github(version ? "releases/tags/v" + version : "releases/latest");
  const asset = release.assets.find(entry => entry.name === "studio-blog.json");
  assert(!release.draft && !release.prerelease && asset?.size < 8 * 1024 * 1024 &&
    /^sha256:[0-9a-f]{64}$/.test(asset.digest), "No verified source asset");
  const bytes = execFileSync("gh", ["api", "repos/" + repo + "/releases/assets/" + asset.id,
    "-H", "Accept: application/octet-stream"], { maxBuffer: 8 * 1024 * 1024 });
  const app = decode(bytes, asset.digest.slice(7));
  assert(release.tag_name === "v" + app.version && (!version || app.version === version) &&
    github("commits/" + release.tag_name).sha === app.revision, "Blog tag or revision mismatch");
  return app;
}

function install(current, app) {
  const { files, ...meta } = app;
  const changes = new Map();
  for (const path of new Set([...Object.keys(current.files), ...Object.keys(files)])) {
    if (current.files[path] === files[path]) continue;
    const target = resolve(root, destination(path));
    assert(!existsSync(target) || (Object.hasOwn(current.files, path) && lstatSync(target).isFile()),
      "Refusing to replace unrelated file " + target);
    changes.set(target, files[path]);
  }
  const previous = new Map([...changes.keys(), resolve(root, lock)].map(path =>
    [path, existsSync(path) ? readFileSync(path) : undefined]));
  const sha256 = hash(serialize(app));
  try {
    for (const [path, text] of changes) {
      if (text === undefined) unlinkSync(path);
      else writeFileSync(path, text);
    }
    writeFileSync(resolve(root, lock), JSON.stringify({ ...meta, sha256 }, null, 2) + "\n");
    verify();
  } catch (err) {
    for (const [path, bytes] of previous) {
      if (bytes) writeFileSync(path, bytes);
      else if (existsSync(path)) unlinkSync(path);
    }
    throw err;
  }
}

function main([command, version, expectedDigest]) {
  const current = verify();
  if (command === "verify") return console.log("Verified Studio Blog", current.version, current.revision);
  assert(command === "update" || command === "check", "Use verify, check or update [X.Y.Z]");
  const app = download(version);
  const digest = hash(serialize(app));
  if (expectedDigest) assert(expectedDigest === digest, "Release changed since verification");
  if (app.version === current.version) {
    assert(serialize(app) === serialize(current), "Published version was replaced");
    return console.log("Already current:", current.version);
  }
  assert(semver.gt(app.version, current.version), "Refusing downgrade. Revert the integration commit instead.");
  if (command === "update") install(current, app);
  console.log(current.version, "->", app.version, digest);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
