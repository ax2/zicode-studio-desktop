import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { resolveWindowsReleaseBaseline } from "./windows-release-baseline.mjs";

const source = "b".repeat(40);
const tagObject = "c".repeat(40);
const digest = `sha256:${"d".repeat(64)}`;
const page1 = "/releases?per_page=100&page=1";
const page2 = "/releases?per_page=100&page=2";

function release(tag, state = "complete") {
  const notes = "Test release notes.";
  const notesHash = createHash("sha256").update(notes).digest("hex");
  return {
    id: 1234,
    tag_name: tag,
    author: { login: "github-actions[bot]" },
    body: `${notes}\n\n<!-- studio-release-v1:${"e".repeat(64)}:${notesHash}:${state}:1234 -->`,
    draft: false,
    prerelease: false,
    published_at: "2026-12-01T00:00:00Z",
    target_commitish: source,
    assets: [{
      name: `ZiCode.Studio.Desktop_${tag.slice(1)}_x64-setup.exe`,
      state: "uploaded",
      size: 1024,
      digest,
    }],
  };
}

test("selects the greatest lower stable Windows release across unordered pages", async () => {
  const calls = [];
  const ref = "refs/tags/v0.8.10";
  const result = await resolveWindowsReleaseBaseline("v0.9.0", async path => {
    calls.push(path);
    if (path === page1) return [
      release("v0.9.0"),
      release("v0.10.0"),
      release("v0.8.15", "pending"),
      { ...release("v0.8.14"), draft: true },
      { ...release("v0.8.13"), prerelease: true },
      { ...release("v0.8.12"), assets: [{ name: "mac-only.dmg" }] },
      release("v0.8.9"),
      ...Array.from({ length: 93 }, () => ({ tag_name: "unrelated-tag" })),
    ];
    if (path === page2) return [release("v0.8.10")];
    assert.equal(path, "/git/ref/tags/v0.8.10");
    return { ref, object: { type: "tag", sha: tagObject } };
  });
  assert.deepEqual(calls, [page1, page2, "/git/ref/tags/v0.8.10"]);
  assert.deepEqual(result, {
    baseline: { tag: "v0.8.10", ref, refSha: tagObject, commit: source, releaseId: 1234, installerDigest: digest },
  });
});

test("an unverified newer Windows release does not silently select an older baseline", async () => {
  const tag = "v0.8.10";
  const valid = release(tag);
  for (const changed of [
    { body: valid.body.replace("Test release", "Edited release") },
    { author: { login: "someone" } },
    { published_at: null },
    { target_commitish: "main" },
    { assets: [{ ...valid.assets[0], digest: null }] },
    { assets: [{ ...valid.assets[0], state: "starter" }] },
    { assets: [...valid.assets, ...valid.assets] },
  ]) {
    const result = await resolveWindowsReleaseBaseline("v0.9.0", async path => {
      assert.equal(path, page1);
      return [{ ...valid, ...changed }, release("v0.8.9")];
    });
    assert.deepEqual(result, { reason: "unverified-windows-release", tag });
  }
});

test("fallback covers unavailable, malformed, ambiguous and bounded listing results", async () => {
  const target = "v0.9.0";
  assert.deepEqual(await resolveWindowsReleaseBaseline("v0.9.0-beta", async () => assert.fail()), {
    reason: "unsupported-target-version",
  });
  assert.deepEqual(await resolveWindowsReleaseBaseline(target, async () => []), {
    reason: "no-previous-stable-windows-release",
  });
  assert.deepEqual(await resolveWindowsReleaseBaseline(target, async () => {
    throw Error("rate limited");
  }), { reason: "public-release-list-unavailable" });

  for (const list of [{ message: "unexpected" }, [release("v0.8.9"), release("v0.8.9")]]) {
    assert.deepEqual(await resolveWindowsReleaseBaseline(target, async () => list), { reason: "invalid-release-list" });
  }
  const page = Array.from({ length: 100 }, () => ({ tag_name: "unrelated-tag" }));
  assert.deepEqual(await resolveWindowsReleaseBaseline(target, async () => page), { reason: "incomplete-release-list" });
});

test("a lightweight tag must point to the exact published commit", async () => {
  const tag = "v0.8.10";
  const result = await resolveWindowsReleaseBaseline("v0.9.0", async path =>
    path === page1 ? [release(tag)] : { ref: `refs/tags/${tag}`, object: { type: "commit", sha: tagObject } });
  assert.deepEqual(result, { reason: "unverified-public-tag-ref", tag });
  const missing = await resolveWindowsReleaseBaseline("v0.9.0", async path => {
    if (path === page1) return [release(tag)];
    throw Error("404");
  });
  assert.deepEqual(missing, { reason: "public-tag-ref-unavailable", tag });
});
