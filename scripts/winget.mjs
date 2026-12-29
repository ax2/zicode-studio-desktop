import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const repository = "ax2/zicode-studio-desktop";
export const id = "ZiCode.Studio";
const home = "https://github.com/" + repository;
const schema = "1.28.0";
const name = "ZiCode Studio Desktop";
// Match NSIS's Publisher in Windows Apps & Features (from the bundle identifier).
const publisher = "zicode";
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function api(path, data, optional = false) {
  const args = ["api", path];
  if (data) args.push("--method", "POST", "--input", "-");
  try {
    return JSON.parse(execFileSync("gh", args, {
      input: data && JSON.stringify(data), encoding: "utf8", timeout: 90000,
      maxBuffer: 24 * 1024 * 1024, windowsHide: true, stdio: "pipe",
    }));
  } catch (error) {
    if (optional && !data && /HTTP 404\b/.test(error.stderr)) return null;
    throw error;
  }
}

export function windowsRelease(release) {
  const { tag_name: tag, assets } = release;
  assert(stable.test(tag) && release.draft === false && release.prerelease === false, "Expected a public stable release");
  const version = tag.slice(1);
  const file = "ZiCode.Studio.Desktop_" + version + "_x64-setup.exe";
  const matches = assets.filter(a => a.name === file);
  assert.equal(matches.length, 1, "Expected one Windows x64 installer");
  const [asset] = matches;
  const url = home + "/releases/download/" + tag + "/" + file;
  assert.equal(asset.browser_download_url, url);
  assert.equal(asset.state, "uploaded");
  assert(asset.size > 0 && /^sha256:[0-9a-f]{64}$/.test(asset.digest));
  return { version, url, sha: asset.digest.slice(7).toUpperCase() };
}

export function previous(releases, current) {
  const older = releases.filter(r => stable.test(r.tag_name) && !r.draft && !r.prerelease &&
    r.assets.some(a => a.name.endsWith("_x64-setup.exe")) &&
    r.tag_name.slice(1).localeCompare(current.version, "en", { numeric: true }) < 0);
  older.sort((a, b) => b.tag_name.localeCompare(a.tag_name, "en", { numeric: true }));
  assert(older.length, "No previous Windows release for upgrade testing");
  return windowsRelease(older[0]);
}

export function manifests({ version, url, sha }) {
  const files = {};
  function add(type, suffix, body) {
    const schemaUrl = "https://aka.ms/winget-manifest." + type + "." + schema + ".schema.json";
    files[id + suffix + ".yaml"] = [
      "# yaml-language-server: $schema=" + schemaUrl, "",
      "PackageIdentifier: " + id, "PackageVersion: " + version, body.trim(),
      "ManifestType: " + type, "ManifestVersion: " + schema, "",
    ].join("\n");
  }
  add("version", "", "DefaultLocale: en-US");
  add("installer", ".installer", `
InstallerType: nullsoft
Scope: user
UpgradeBehavior: install
InstallerSwitches:
  Silent: /S
  SilentWithProgress: /S
  Upgrade: /UPDATE
ProductCode: ${name}
Installers:
- Architecture: x64
  InstallerUrl: ${url}
  InstallerSha256: ${sha}`);
  for (const locale of ["en-US", "zh-CN"]) {
    const english = locale === "en-US";
    add(english ? "defaultLocale" : "locale", ".locale." + locale, `
PackageLocale: ${locale}
Publisher: ${publisher}
PublisherUrl: https://github.com/ax2
PublisherSupportUrl: ${home}/issues
PackageName: ${name}
PackageUrl: ${home}
License: MIT
LicenseUrl: ${home}/blob/v${version}/LICENSE
ShortDescription: ${english ? "Local-first desktop workspace for AI chat, coding, mail, notes, blogging and developer tools." : "本地优先的桌面工作台，集成 AI 对话、编程、邮件、备忘、博客和开发工具。"}
ReleaseNotesUrl: ${home}/releases/tag/v${version}`);
  }
  return files;
}

export function latest(tag, read = api) {
  const r = read("repos/" + repository + "/releases/latest");
  if (tag !== "latest") assert.equal(r.tag_name, tag, "Only the latest official release is eligible");
  return windowsRelease(r);
}

export function fingerprint(files) {
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

export function prepare(tag, dir) {
  const current = latest(tag);
  const prior = previous(api("repos/" + repository + "/releases?per_page=100"), current);
  for (const r of [prior, current]) {
    const path = join(dir, r.version);
    mkdirSync(path, { recursive: true });
    for (const [file, yaml] of Object.entries(manifests(r))) {
      writeFileSync(join(path, file), yaml, { flag: "wx" });
    }
    console.log(r.version, r.sha, r.url);
  }
  const outputs = ["current=" + current.version, "previous=" + prior.version, "fingerprint=" + fingerprint(manifests(current))];
  console.log(outputs.join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs.join("\n") + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  prepare(process.argv[2], process.argv[3]);
}
