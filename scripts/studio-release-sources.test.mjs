import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { components, resolveSources, componentNotes, requireCurrent, readLock, run } from "./studio-release-sources.mjs";
import { syncSources } from "./sync-studio-sources.mjs";
import { appNames } from "./studio-app.mjs";

function fixture() {
  const files = new Map();
  const data = {};
  for (const [index, name] of components.entries()) {
    const file = "studio-" + name + ".lock.json";
    const raw = readLock(file);
    const pin = JSON.parse(raw);
    files.set(file, raw);
    data["r" + index] = {
      nameWithOwner: name === "tools" ? "ax2/zicode-tools" : "ax2/zicode-studio-" + name,
      latestRelease: {
        tagName: "v" + pin.version, isDraft: false, isPrerelease: false, publishedAt: "2026-12-27",
        tagCommit: {oid: pin.revision}, releaseAssets: {pageInfo: {hasNextPage: false},
          nodes:[{name:"studio-" + name + ".json", size:900, digest:"sha256:" + pin.sha256}]},
      },
    };
  }
  const options = {read: file => files.get(file), write: (file, body) => files.set(file, body),
    check: () => {}, verify: () => {}};
  return {data, files, options, rows: () => resolveSources(data, options.read)};
}

test("the sync CLI can load the decoders and finish when all seven locks are current", () => {
  // Run the real entrypoint in a fresh module graph. No network or lock writes.
  const script = `
    import childProcess from "node:child_process";
    import { readFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { pathToFileURL } from "node:url";
    import { resolve } from "node:path";
    childProcess.execFileSync = (command, args) => {
      if (command !== "gh" || args[0] !== "api" || args[1] !== "graphql") throw Error("Unexpected command");
      return readFileSync(0, "utf8");
    };
    syncBuiltinESMExports();
    process.argv = [process.execPath, resolve("scripts/studio-release-sources.mjs"), "sync"];
    await import(pathToFileURL(process.argv[1]).href);
  `;
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    input: JSON.stringify({data: fixture().data}), encoding: "utf8", timeout: 15000, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.match(/^ax2\//gm)?.length, components.length);
});

test("six independent apps and SDK appear once, from locked tags and commits only", () => {
  assert.deepEqual(components, [...appNames, "sdk"]);
  const {rows} = fixture();
  const notes = componentNotes(rows());
  assert.equal(notes.match(/\/releases\/tag\//g).length, 7);
  for (const {repo, pin} of rows()) {
    assert(notes.includes(repo + "/releases/tag/v" + pin.version));
    assert(notes.includes(repo + "/commit/" + pin.revision));
  }
  assert.throws(() => readLock("studio-blog.lock.json", "main"), /full frozen commit/);
});

test("rejects untrusted repository, drafts, incomplete assets, drift and downgrades", () => {
  for (const change of [
    d => {d.r0.nameWithOwner = "elsewhere/fork";},
    d => {d.r1.latestRelease = null;},
    d => {d.r0.latestRelease.isDraft = true;},
    d => {d.r1.latestRelease.isPrerelease = true;},
    d => {d.r0.latestRelease.tagName = "v2.0.0-rc.1";},
    d => {d.r0.latestRelease.tagName = "v0.0.0";},
    d => {d.r2.latestRelease.tagCommit.oid = "c".repeat(40);},
    d => {d.r4.latestRelease.releaseAssets.nodes[0].digest = "sha256:" + "d".repeat(64);},
    d => {d.r3.latestRelease.releaseAssets.nodes = [];},
    d => {d.r6.latestRelease.tagName = "v2.0.0";},
    d => {d.r6.latestRelease.releaseAssets.pageInfo.hasNextPage = true;},
    d => {d.r5.latestRelease.releaseAssets.nodes[0].size = 8388608;},
  ]) {
    const {data, rows} = fixture();
    change(data);
    assert.throws(rows);
  }
});

test("a later release requires fresh integration, never a changed candidate or notes", () => {
  const {data, rows, files, options} = fixture();
  const start = new Map(files);
  syncSources(rows(), {...options, write: assert.fail, verify: assert.fail});
  data.r0.latestRelease.tagName = "v9.0.0";
  data.r6.latestRelease.tagName = "v1.99.0";
  assert.throws(() => requireCurrent(rows()), /blog.*sdk/);
  assert.throws(() => componentNotes(rows()), /Refresh/);
  assert.deepEqual(files, start);
  const order = [];
  syncSources(rows(), {...options, verify: row => order.push(row.name), write: (path, value) => {
    assert.deepEqual(order, ["blog", "sdk"]);
    files.set(path, value);
  }});
  requireCurrent(rows());
  assert.equal([...files].filter(([file, raw]) => start.get(file) !== raw).length, 2);
});

test("a dirty lock, verification error, write failure or concurrent edit preserves local work", () => {
  const {data, rows, files, options} = fixture();
  const start = new Map(files);
  data.r0.latestRelease.tagName = "v9.0.0";
  data.r1.latestRelease.tagName = "v9.0.0";
  const selected = rows();
  const fail = () => {throw Error("fixture error");};
  assert.throws(() => syncSources(selected, {...options, check:fail}), /fixture error/);
  assert.throws(() => syncSources(selected, {...options, verify:row => {
    if (row.name === "browser") fail();
  }}), /fixture error/);
  assert.throws(() => syncSources(selected, {...options, write:(file, body) => {
    if (file === selected[1].file) fail();
    files.set(file, body);
  }}), /fixture error/);
  assert.deepEqual(files, start);
  files.set(selected[1].file, "user edit");
  assert.throws(() => syncSources(selected, options), /Lock changed/);
  assert.equal(files.get(selected[1].file), "user edit");
  assert.equal(files.get(selected[0].file), start.get(selected[0].file));
});

test("historical releases avoid network; current candidate, release and immutable notes check the locks", async () => {
  await run(["check", "v0.8.26"]);
  await run(["notes", "v0.8.25", "a".repeat(40)]);
  await assert.rejects(run(["check", "invalid"]), /Invalid release tag/);
  await assert.rejects(run(["notes", "v0.8.27", "main"]), /frozen source/);
  const text = file => readFileSync(new URL(file, import.meta.url), "utf8");
  const release = text("../.github/workflows/release.yml");
  assert.match(release, /node "\$RUNNER_TEMP\/studio-release-sources\.mjs" check "\$RELEASE_TAG"/);
  assert.match(release, /node scripts\/studio-release-sources\.mjs notes "\$RELEASE_TAG" "\$RELEASE_SHA" >> "\$RUNNER_TEMP\/base-notes\.md"/);
  assert.match(text("../.github/workflows/windows-candidate.yml"), /node scripts\/studio-release-sources\.mjs check/);
  assert.match(text("./release.sh"), /node scripts\/studio-release-sources\.mjs check "\$TAG"/);
});
