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
    version: "0.8.27-dev.1", tag: "dev-0.8.27.1", installer: "ZiCode.Studio.Desktop_0.8.27-dev.1_x64-setup.exe",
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

test("development only overrides the build version and the update feed marker", () => {
  const doc = make();
  assert.deepEqual(developmentConfig(doc.version), { version: doc.version });
  const desktop = JSON.parse(read("src-tauri/tauri.conf.json"));
  assert.equal(desktop.productName, "ZiCode Studio Desktop");
  assert.equal(desktop.identifier, "com.zicode.studio.desktop");
  assert.equal(desktop.mainBinaryName ?? "zicode-studio-desktop", "zicode-studio-desktop");
  const html = read("public/index.html");
  const dev = developmentPage(html);
  assert.equal(dev.replace('content="development"', 'content="stable"'), html);
  assert.throws(() => developmentPage(dev));
  const profile = read("src-tauri/src/desktop_profile.rs");
  assert.match(profile, /initialize_with_selection\(arguments, persistent_profile::selected\)/);
  assert.doesNotMatch(profile, /studio-development|ZICODE_STUDIO_DEV_HOME/);
  assert.doesNotMatch(read("src-tauri/src/application_context.rs"), /studio-development|desktop\.development/);
  const body = notes(doc, "b".repeat(64));
  assert.match(body, /原位替换/);
  assert.match(body, /共用安装目录、数据和设置/);
  for (const entry of [doc.desktop, ...doc.sources]) assert(body.includes(entry.repository + "/commit/" + entry.revision));
});

test("the directory page checks for a running desktop without preparing the destination", () => {
  const hooks = read("src-tauri/windows/hooks.nsh");
  const source = read("src-tauri/windows/installer-safe.nsi");
  const leave = hooks.match(/Function StudioDirectoryLeave\b([\s\S]*?)FunctionEnd/)?.[1];
  const inspection = hooks.match(/Function StudioCheckFolder\b([\s\S]*?)FunctionEnd/)?.[1];
  assert.ok(leave && inspection);
  assert.match(source, /MUI_PAGE_CUSTOMFUNCTION_LEAVE StudioDirectoryLeave\s+!insertmacro MUI_PAGE_DIRECTORY/);
  assert.match(leave, /ZiCodeRequireStopped[\s\S]*Call StudioCheckFolder/);
  assert.doesNotMatch(leave + inspection, /CreateDirectory|GetTempFileName|Call StudioProbeWritableFolder/);
  assert.match(hooks, /!macro ZiCodeStudioPreflight\s+Call StudioCheckFolder[\s\S]*Call StudioProbeWritableFolder/);
});

test("both channels validate the same installation before and after copying", () => {
  const hooks = read("src-tauri/windows/hooks.nsh");
  const source = read("src-tauri/windows/installer-safe.nsi");
  const early = source.slice(source.indexOf("Section EarlyChecks"), source.indexOf("Section Install"));
  const install = source.slice(source.indexOf("Section Install"), source.indexOf("Function .onInstSuccess"));
  assert.match(source, /PLACEHOLDER_INSTALL_DIR\}"[\s\S]*GetCommandLineW[\s\S]* \/D=[\s\S]*SetErrorLevel 44\s+Quit[\s\S]*Call RestorePreviousInstallLocation/);
  assert.match(early, /ZiCodeRequireStopped[\s\S]*!insertmacro ZiCodeStudioPreflight/);
  assert.match(hooks, /!macro ZiCodeStudioPreflight[\s\S]*Call StudioCheckFolder[\s\S]*SetErrorLevel 44/);
  assert.match(source, /AllowSkipFiles off/);
  assert.doesNotMatch(source + hooks, /DevSourcePage|DevSaveChoice|DEV_SOURCE/);
  assert.match(install, /!insertmacro ZiCodeWriteUninstaller[\s\S]*WriteRegStr .*"DisplayVersion"/);
  assert.match(install, /WriteRegStr .*"QuietUninstallString"[\s\S]*!insertmacro ZiCodeStudioVerifyInstall/);
  assert.match(hooks, /!macro ZiCodeStudioVerifyInstall[\s\S]*ReadRegStr .*"InstallLocation"[\s\S]*ReadRegStr .*"UninstallString"/);
  const smoke = read("scripts/test-development-installer.ps1");
  assert.ok(smoke.includes("Assert-DevStartup $personal"));
  assert.ok(smoke.includes("zicode-studio-desktop.exe"));
  assert.ok(smoke.includes("Installed application differs"));
  assert.ok(smoke.includes("foreach ($file in @($old, $oldUninstaller))"));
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
