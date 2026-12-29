import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fingerprint, latest, manifests, previous, repository, windowsRelease } from "./winget.mjs";
import { submit } from "./winget-submit.mjs";

function fixture(version = "0.8.26") {
  const name = "ZiCode.Studio.Desktop_" + version + "_x64-setup.exe";
  const url = "https://github.com/" + repository + "/releases/download/v" + version + "/" + name;
  return {
    tag_name: "v" + version, draft: false, prerelease: false,
    assets: [{ name, state: "uploaded", size: 42, digest: "sha256:" + "a".repeat(64), browser_download_url: url }],
  };
}
const release = windowsRelease(fixture());
const files = manifests(release);
const hash = fingerprint(files);
test("use versioned official assets only, never Dev, draft, replaced or missing artifacts", () => {
  for (const change of [{ draft: true }, { prerelease: true }, { tag_name: "dev-0.8.27.1" },
    { tag_name: "v0.8.27-dev.41" }, { assets: [] }, { assets: [...fixture().assets, ...fixture().assets] }]) {
    assert.throws(() => windowsRelease({ ...fixture(), ...change }));
  }
  for (const change of [{ state: "new" }, { size: 0 }, { digest: "" }, { browser_download_url: "https://example.org" }]) {
    assert.throws(() => windowsRelease({ ...fixture(), assets: [{ ...fixture().assets[0], ...change }] }));
  }
  assert.throws(() => latest("v0.8.25", () => fixture()));
});
test("upgrade starts from the newest strictly older Windows stable version", () => {
  assert.equal(previous([fixture("0.8.9"), fixture("0.8.10"), fixture("0.9.0"), fixture(),
    { ...fixture("0.8.25"), prerelease: true }], release).version, "0.8.10");
  assert.throws(() => previous([fixture()], release));
});
test("four deterministic x64, per-user, localized manifests for one package", () => {
  assert.equal(Object.keys(files).length, 4);
  const installer = files["ZiCode.Studio.installer.yaml"];
  for (const part of [release.url, release.sha, "Scope: user", "Architecture: x64", "InstallerType: nullsoft",
    "ProductCode: ZiCode Studio Desktop", "SilentWithProgress: /S", "Upgrade: /UPDATE"]) assert(installer.includes(part));
  assert.equal(fingerprint(manifests(release)), hash);
  assert.notEqual(fingerprint(manifests({ ...release, sha: "B".repeat(64) })), hash);
});
test("a repeated, conflicting or mismatched submission never pushes", () => {
  const fake = (path, data) => {
    assert.equal(data, undefined);
    if (path.endsWith("/latest")) return fixture();
    if (path.includes("/contents/")) return null;
    if (path.includes("/pulls?")) return [{ state: "open", html_url: "existing PR" }];
    assert.fail(path);
  };
  assert.equal(submit("v0.8.26", hash, fake), "existing PR");
  assert.throws(() => submit("v0.8.26", "wrong", fake), /differs/);
  assert.throws(() => submit("v0.8.26", hash, (p,d) => p.includes("/pulls?") ? [{ state: "closed" }] : fake(p,d)), /closed/);
  assert.throws(() => submit("v0.8.26", hash, (p,d) =>
    p.includes("/pulls?") ? [] : p.startsWith("search/") ? {total_count: 1} : fake(p,d)), /competing/);
});
test("only successful stable publication triggers submission and never exposes cross-repo credentials to the installer", () => {
  const workflow = file => readFileSync(new URL("../.github/workflows/" + file + ".yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(workflow("release"), /needs: \[prepare-release, publish-release\]\s+uses: .\/\.github\/workflows\/winget.yml/);
  assert(!workflow("development").includes("winget.yml"));
  const [verify, send] = workflow("winget").split("\n  submit:\n");
  assert(!verify.includes("secrets.WINGET_TOKEN"));
  assert(verify.includes("scripts/test-winget.ps1"));
  assert(send.includes("needs: verify") && send.includes("inputs.submit") && send.includes("needs.verify.outputs.fingerprint"));
});
