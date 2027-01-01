import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { components } from "./studio-release-sources.mjs";
import { downloadPinnedSource } from "./studio-pinned-source.mjs";
import { hash } from "./studio-sdk.mjs";

const content = Buffer.from("locked source");
const pinFor = name => ({
  ...JSON.parse(readFileSync("studio-" + name + ".lock.json")), sha256: hash(content),
});
const pin = pinFor("sdk");
const tag = "v" + pin.version;
const direct = "https://github.com/ax2/zicode-studio-sdk/releases/download/" + tag + "/studio-sdk.json";
const api = "https://api.github.com/repos/ax2/zicode-studio-sdk/releases/";
const asset = {
  id: 17, name: "studio-sdk.json", state: "uploaded", size: content.length,
  digest: "sha256:" + pin.sha256, url: api + "assets/17", browser_download_url: direct,
};
const release = { tag_name: tag, draft: false, prerelease: false, assets: [asset] };
const fail = status => { throw Object.assign(Error("not for logs"), { status }); };

beforeEach(t => { t.mock.method(console, "warn", () => {}); });

function fromApi(doc = release, bytes = content, status = 28) {
  const calls = [];
  const run = () => downloadPinnedSource("sdk", pin, (url, limit, accept) => {
    calls.push([url, limit, accept]);
    if (calls.length === 1) return fail(status);
    if (calls.length === 2) return Buffer.from(JSON.stringify(doc));
    return bytes;
  });
  return { calls, run };
}

test("direct requests use the exact locked release of each upstream without an API call", () => {
  for (const name of components) {
    const locked = pinFor(name);
    const project = name === "tools" ? "zicode-tools" : "zicode-studio-" + name;
    let calls = 0;
    const bytes = downloadPinnedSource(name, locked, (url, limit) => {
      calls++;
      assert.equal(url, "https://github.com/ax2/" + project + "/releases/download/v" + locked.version + "/studio-" + name + ".json");
      assert.equal(limit, (name === "sdk" ? 4 : 8) * 1024 * 1024);
      return content;
    });
    assert.equal(bytes, content);
    assert.equal(calls, 1);
  }
});

test("a timeout requests exactly the pinned public metadata and numeric asset", () => {
  const { calls, run } = fromApi();
  assert.equal(run(), content);
  assert.equal(console.warn.mock.callCount(), 1);
  assert.match(console.warn.mock.calls[0].arguments[0], /curl 28.*pinned GitHub Release asset/);
  assert.deepEqual(calls, [
    [direct, 4194304, "application/octet-stream"],
    [api + "tags/" + tag, 1048576, "application/vnd.github+json"],
    [api + "assets/17", content.length, "application/octet-stream"],
  ]);
});

test("DNS, connection and interrupted transfers use the same bounded recovery path", () => {
  for (const code of [6, 7, 18, 52, 55, 56, 92]) {
    const { calls, run } = fromApi(release, content, code);
    assert.equal(run(), content);
    assert.deepEqual(calls.map(([url]) => url), [direct, api + "tags/" + tag, api + "assets/17"]);
  }
});

test("bad locks, certificate errors, HTTP rejection and corrupt downloads never trigger a second source", () => {
  let calls = 0;
  const directOnly = () => { calls++; return Buffer.from("changed"); };
  for (const change of [{ id: "com.zicode.mail" }, { version: "1.0.0-dev.2" }, { sha256: "1" }]) {
    assert.throws(() => downloadPinnedSource("sdk", { ...pin, ...change }, directOnly), /Invalid pinned/);
  }
  assert.throws(() => downloadPinnedSource("../other", pin, directOnly), /Invalid pinned/);
  assert.equal(calls, 0);
  assert.throws(() => downloadPinnedSource("sdk", pin, directOnly), /digest mismatch/);
  assert.equal(calls, 1);
  for (const code of [22, 60, 63, null]) {
    let count = 0;
    assert.throws(() => downloadPinnedSource("sdk", pin, () => { count++; return fail(code); }), /direct download failed/);
    assert.equal(count, 1);
  }
});

test("rejects mismatched release metadata before any asset request", () => {
  for (const doc of [
    null, { ...release, draft: true }, { ...release, prerelease: true }, { ...release, tag_name: "v0.0.0" },
    { ...release, assets: [] }, { ...release, assets: [asset, asset] },
    ...[{ name: "other.json" }, { state: "new" }, { digest: "sha256:" + "0".repeat(64) },
      { id: -1 }, { size: 0 }, { size: 4194304 }, { url: "https://example.com/assets/17" },
      { browser_download_url: "https://example.com/studio-sdk.json" }].map(fields =>
      ({ ...release, assets: [{ ...asset, ...fields }] })),
  ]) {
    const { calls, run } = fromApi(doc);
    assert.throws(run, /release metadata does not match/);
    assert.equal(calls.length, 2);
  }
});

test("the alternate route also rejects wrong sizes and same-size corruption", () => {
  assert.throws(fromApi(release, Buffer.alloc(1)).run, /unexpected API asset size/);
  assert.throws(fromApi(release, Buffer.alloc(content.length)).run, /source digest mismatch/);
});

test("a second transport failure reports component, version and stage without raw network details", () => {
  for (const stage of ["metadata", "asset"]) {
    let count = 0;
    assert.throws(() => downloadPinnedSource("sdk", pin, () => {
      count++;
      if (count === 2 && stage === "asset") return Buffer.from(JSON.stringify(release));
      return fail(7);
    }), error => error.message.includes("ax2/zicode-studio-sdk " + tag) &&
      error.message.includes(stage) && error.message.includes("curl 7") && !error.message.includes("not for logs"));
    assert.equal(count, stage === "metadata" ? 2 : 3);
  }
});
