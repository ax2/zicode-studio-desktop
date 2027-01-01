// This file and release-issue-policy.mjs also run from the trusted workflow's
// temporary directory. Treat the candidate's files as data, never as imports.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { independentReleases } from "./release-issue-policy.mjs";

export const components = ["blog", "browser", "mail", "notes", "tools", "visual-assets", "sdk"];
const labels = ["博客", "浏览器", "邮箱", "备忘", "工具中心", "视觉中心", "Studio SDK"];
const repository = name => name === "tools" ? "zicode-tools" : "zicode-studio-" + name;
const stable = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const revision = /^[a-f0-9]{40}$/;
const digest = /^[a-f0-9]{64}$/;

function releases() {
  const query = "query StudioSources {" + components.map((name, index) =>
    'r' + index + ':repository(owner:"ax2",name:"' + repository(name) + '"){' +
    "nameWithOwner latestRelease{tagName publishedAt isDraft isPrerelease tagCommit{oid} " +
    "releaseAssets(first:100){pageInfo{hasNextPage} nodes{name size digest}}}}").join(" ") + "}";
  const response = JSON.parse(execFileSync("gh", ["api", "graphql", "--input", "-"], {
    encoding: "utf8", input: JSON.stringify({query}), timeout: 60000, windowsHide: true,
  }));
  assert(!response.errors && response.data, "Cannot resolve stable Studio releases");
  return response.data;
}

export function readLock(file, source) {
  if (source) {
    assert(revision.test(source), "Expected a full frozen commit");
    return execFileSync("git", ["show", source + ":" + file], {encoding: "utf8", windowsHide: true});
  }
  const stat = lstatSync(file);
  assert(stat.isFile() && stat.nlink === 1, "Expected a regular lock file: " + file);
  return readFileSync(file, "utf8");
}

export function resolveSources(data, read = readLock) {
  return components.map((name, index) => {
    const repo = "ax2/" + repository(name);
    const file = "studio-" + name + ".lock.json";
    const raw = read(file);
    const pin = JSON.parse(raw);
    const sdk = name === "sdk";
    assert(pin.format === 1 && pin.id === (sdk ? "@zicode/studio-sdk" : "com.zicode." + name) &&
      (sdk ? pin.contract : pin.sdk) === "1.0.0" && Object.keys(pin).length === 6 &&
      typeof pin.version === "string" && stable.test(pin.version) && revision.test(pin.revision) &&
      digest.test(pin.sha256) && (!sdk || pin.version.startsWith("1.")), "Invalid lock: " + file);
    const result = data["r" + index];
    const release = result?.latestRelease;
    assert(result?.nameWithOwner === repo && release?.publishedAt && release.isDraft === false &&
      release.isPrerelease === false && release.tagName?.startsWith("v") &&
      stable.test(release.tagName.slice(1)) && revision.test(release.tagCommit?.oid),
    "Missing or invalid stable release: " + repo);
    const version = release.tagName.slice(1);
    const assets = release.releaseAssets;
    const matches = assets.nodes.filter(a => a.name === "studio-" + name + ".json");
    const asset = matches[0];
    assert(!assets.pageInfo.hasNextPage && matches.length === 1 && asset.size > 0 &&
      asset.size < (sdk ? 4 : 8) * 1024 * 1024 && /^sha256:[a-f0-9]{64}$/.test(asset.digest),
    "Missing or invalid release asset: " + repo);
    assert(!sdk || version.startsWith("1."), "Incompatible SDK major version");
    const next = {...pin, version, revision: release.tagCommit.oid, sha256: asset.digest.slice(7)};
    const changed = version !== pin.version;
    if (changed) {
      assert(version.localeCompare(pin.version, "en", {numeric: true}) > 0, "Refusing downgrade: " + repo);
    } else {
      assert.deepEqual(next, pin, "Published tag or asset changed: " + repo);
    }
    return {name, label: labels[index], repo, file, raw, pin, next, changed};
  });
}

export function requireCurrent(rows) {
  const stale = rows.filter(r => r.changed).map(r => r.name + " " + r.pin.version + " -> " + r.next.version);
  if (stale.length) throw Error("Refresh, review and rebuild the candidate with bun run release:sync-sources: " + stale.join(", "));
}

export function componentNotes(rows) {
  requireCurrent(rows);
  const list = rows.map(({label, repo, pin}) => "- [" + label + " v" + pin.version +
    "](https://github.com/" + repo + "/releases/tag/v" + pin.version + ") · [" + pin.revision.slice(0, 10) +
    "](https://github.com/" + repo + "/commit/" + pin.revision + ")");
  return "\n\n## 内置应用与 SDK\n\n" + list.join("\n");
}

export async function run([mode, tag, source, ...extra]) {
  assert(["sync", "check", "notes"].includes(mode) && !extra.length, "Use sync, check [tag] or notes tag source");
  if (mode === "notes") assert(tag && revision.test(source), "Expected a tag and frozen source");
  else assert(!source && (mode !== "sync" || !tag), "Unexpected release arguments");
  if (tag !== undefined) {
    assert(/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag), "Invalid release tag");
    if (!independentReleases(tag)) return;
  }
  const rows = resolveSources(releases(), file => readLock(file, source));
  if (mode === "notes") return console.log(componentNotes(rows));
  if (mode === "sync") {
    const { syncSources } = await import("./sync-studio-sources.mjs");
    syncSources(rows, {read: readLock});
  } else requireCurrent(rows);
  for (const {repo, next} of rows) console.log(repo, next.version, next.revision, next.sha256);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run(process.argv.slice(2));
