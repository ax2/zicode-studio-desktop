import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { appNames, sourceApp } from "./studio-app.mjs";
import { desktop, developmentBuild, manifest, upstreams, validateManifest } from "./studio-development-contract.mjs";
import { developmentConfig, developmentPage } from "./studio-development.mjs";
import { notes, verifyRelease } from "./publish-development.mjs";

const read = file => readFileSync(file, "utf8");
const head = "a".repeat(40);
const env = {
  GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REPOSITORY: desktop,
  GITHUB_REF: "refs/heads/stable", GITHUB_SHA: head, GITHUB_RUN_NUMBER: "1", GITHUB_RUN_ATTEMPT: "1",
};
const pins = upstreams.map(name => ({ name, pin: JSON.parse(read("studio-" + name + ".lock.json")) }));
const make = () => manifest(head, pins, 1, 1, "0.8.26");
const validate = (doc, environment = env) => validateManifest(doc, environment, head, "0.8.26");

test("builds get unique development tags, including a full rerun", () => {
  assert.deepEqual(developmentBuild("0.8.26", 1, 1), {
    version: "0.8.27-dev.1", tag: "dev-0.8.27.1", installer: "ZiCode.Studio.Dev_0.8.27-dev.1_x64-setup.exe",
  });
  assert.equal(developmentBuild("0.8.26", 1, 2).tag, "dev-0.8.27.2");
  assert.equal(developmentBuild("0.8.26", 2, 1).tag, "dev-0.8.27.11");
  for (const args of [["0.8.26-beta", 1, 1], ["0.8.65535", 1, 1], ["0.8.26", 1, 11], ["0.8.26", 0, 1], ["0.8.26", 6555, 1]]) {
    assert.throws(() => developmentBuild(...args));
  }
});

test("requires stable plus every main revision and digest, no foreign metadata or CLI overrides", () => {
  const doc = make();
  validate(doc);
  assert.deepEqual(upstreams.slice(1), appNames);
  for (const name of appNames) assert(doc.sources.some(s => s.repository === sourceApp(name).repo));
  for (const changes of [
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_REPOSITORY: "elsewhere/desktop" }, { GITHUB_SHA: "b".repeat(40) },
    { GITHUB_REF: "refs/heads/main" }, { GITHUB_RUN_NUMBER: "2" }, { GITHUB_ACTIONS: "false" },
  ]) assert.throws(() => validate(doc, { ...env, ...changes }));
  for (const change of [
    d => { d.sources.pop(); }, d => { d.sources.reverse(); }, d => { d.sources.push(d.sources[1]); },
    d => { d.sources[0].contract = "2.0.0"; }, d => { d.sources[1].branch = "other"; },
    d => { d.sources[2].revision = "main"; }, d => { d.sources[3].repository += "-fork"; },
    d => { d.sources[4].sha256 = "0"; }, d => { d.sources[5].id = "com.zicode.mail"; },
    d => { d.sources[6].script = "run"; }, d => { d.channel = "stable"; }, d => { d.desktop.branch = "main"; },
    d => { d.tag = "v0.8.27"; }, d => { d.installer = "../setup.exe"; },
  ]) {
    const unsafe = structuredClone(doc);
    change(unsafe);
    assert.throws(() => validate(unsafe));
  }
});

test("development identity covers install, browser view, Rust feature and updater", () => {
  const doc = make();
  const config = developmentConfig(doc.version);
  assert.equal(config.identifier, "com.zicode.studio.desktop.development");
  assert.equal(config.mainBinaryName, "zicode-studio-dev");
  assert.equal(config.productName, "ZiCode Studio Dev");
  assert.equal(config.version, doc.version);
  assert.equal(config.bundle.createUpdaterArtifacts, false);
  assert.deepEqual(config.bundle.windows.nsis.languages, ["English", "SimpChinese"]);
  assert.deepEqual(config.plugins.updater.endpoints, []);
  const html = developmentPage(read("public/index.html"));
  assert(html.includes('name="studio-release-channel" content="development"'));
  assert(html.includes("<title>ZiCode Studio Dev</title>"));
  assert.throws(() => developmentPage(html));
  assert(read("src-tauri/src/application_context.rs").includes(config.identifier));
  const hooks = read("src-tauri/windows/hooks.nsh");
  assert(hooks.includes(config.mainBinaryName + ".exe") && hooks.includes("zicode-studio-desktop.exe"));
  const body = notes(doc, "b".repeat(64));
  assert.match(body, /默认.*独立资料/);
  assert.match(body, /下次启动使用的资料/);
  for (const entry of [doc.desktop, ...doc.sources]) assert(body.includes(entry.repository + "/commit/" + entry.revision));
});

test("Dev checks the destination before copying and the installation before saving a choice", () => {
  const hooks = read("src-tauri/windows/hooks.nsh");
  const source = read("src-tauri/windows/installer-safe.nsi") + "\n" + hooks;
  const early = source.slice(source.indexOf("Section EarlyChecks"), source.indexOf("Section Install"));
  const install = source.slice(source.indexOf("Section Install"), source.indexOf("Function .onInstSuccess"));
  assert.match(source, /PLACEHOLDER_INSTALL_DIR\}"[\s\S]*GetCommandLineW[\s\S]* \/D=[\s\S]*SetErrorLevel 44\s+Quit[\s\S]*Call RestorePreviousInstallLocation/);
  assert.match(early, /ZiCodeRequireStopped[\s\S]*!insertmacro ZiCodeDevPreflight/);
  assert.match(hooks, /!macro ZiCodeDevPreflight[\s\S]*Call DevCheckFolder[\s\S]*SetErrorLevel 44/);
  assert.match(source, /!if "\${MAINBINARYNAME}" == "zicode-studio-dev"[\s\S]*AllowSkipFiles off/);
  assert.match(install, /WriteUninstaller[\s\S]*!insertmacro ZiCodeDevVerifyInstall/);
  assert.match(hooks, /!macro ZiCodeDevVerifyInstall[\s\S]*ReadRegStr .*"InstallLocation"[\s\S]*ReadRegStr .*"UninstallString"[\s\S]*Call DevSaveChoice/);
  const page = source.slice(source.indexOf("Function DevSourcePage"), source.indexOf("Function DevSourceLeave"));
  assert.match(page, /Silent[\s\S]*PassiveMode[\s\S]*UpdateMode[\s\S]*Abort/);
  assert.match(page, /StrCpy \$DevOriginal "separate"/);
  assert.match(source, /FileWrite \$1 "\$DevNext"[\s\S]*MoveFileExW/);
  assert(!source.includes("desktop-profile.json"));
  const native = read("src-tauri/src/desktop_profile/development.rs");
  for (const mode of ["daily", "separate"]) {
    assert(source.includes('StrCpy $DevNext "' + mode + '"'));
    assert(native.includes('Ok(b"' + mode + '")'));
  }
  assert(source.includes('!define DEV_SOURCE "${DEV_FOLDER}\\data-source"'));
  assert(native.includes('const SOURCE: &str = "data-source";'));
});

test("a partial, altered or stable release cannot pass development publication checks", () => {
  const doc = make();
  const file = { name: doc.installer, size: 1024, sha256: "2".repeat(64) };
  const expected = {
    draft: false, prerelease: true, tag_name: doc.tag, target_commitish: head,
    assets: [{ ...file, state: "uploaded", digest: "sha256:" + file.sha256,
      browser_download_url: "https://github.com/" + desktop + "/releases/download/" + doc.tag + "/" + file.name }],
  };
  verifyRelease(expected, doc, [file], false);
  for (const override of [{ draft: true }, { prerelease: false }, { tag_name: "v0.8.27" }, { assets: [] },
    { assets: [{ ...expected.assets[0], digest: "sha256:abc" }] },
    { assets: [{ ...expected.assets[0], browser_download_url: "https://example.com" }] }]) {
    assert.throws(() => verifyRelease({ ...expected, ...override }, doc, [file], false));
  }
});

test("only a fresh trusted publisher receives release permissions", () => {
  const flow = parse(read(".github/workflows/development.yml"));
  assert.deepEqual(Object.keys(flow.on), ["workflow_dispatch"]);
  assert.deepEqual(flow.permissions, { contents: "read" });
  const { build, publish } = flow.jobs;
  assert.equal(build.permissions, undefined);
  assert.equal(build["runs-on"], "windows-2022");
  assert.equal(publish.needs, "build");
  assert.equal(publish.permissions.contents, "write");
  assert(publish.if.includes("refs/heads/stable"));
  assert(!JSON.stringify(build).includes("github.token"));
  assert(!JSON.stringify(flow).includes("secrets."));
  for (const job of [build, publish]) {
    assert.equal(job.steps.find(step => step.uses?.startsWith("actions/checkout@")).with["persist-credentials"], false);
  }
  const steps = build.steps.map(step => step.run || step.uses).join("\n");
  assert.match(steps, /freeze[\s\S]+apps:verify[\s\S]+bun run test[\s\S]+--features studio-development[\s\S]+test-development-installer[\s\S]+upload-artifact/);
  assert.deepEqual(publish.steps.filter(s => s.run).map(s => s.run), ['node scripts/publish-development.mjs "$env:RUNNER_TEMP/verified"']);
});
