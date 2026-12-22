import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { decode, verify } from "./studio-browser.mjs";

const app = verify();
function check(data, digest) {
  const bytes = Buffer.from(JSON.stringify(data) + "\n");
  return decode(bytes, digest ?? createHash("sha256").update(bytes).digest("hex"));
}

test("desktop source matches the canonical published package", () => {
  assert.deepEqual(check(app), app);
});
test("rejects corrupted, mismatched and incomplete publications", () => {
  assert.throws(() => check(app, "0".repeat(64)), /digest/);
  for (const override of [{ id: "com.zicode.blog" }, { sdk: "0.0.0" }, { version: "latest" },
    { revision: "main" }, { files: {} }]) {
    assert.throws(() => check({ ...app, ...override }));
  }
});
test("never maps incoming source to arbitrary Host files or case aliases", () => {
  for (const key of ["../package.json", "src/../main.ts", "src/Browser-app.js",
    "src/config.js", "native/src/main.rs", "native/src/site.rs", "native/store.rs", "native/src/tags/../catalog.rs", "src/browser-app.js.map", "src/browser-bad.test.css", "src/browser-app.jsx", "src/host.js", "blog.css", "src/test.ts:other"]) {
    assert.throws(() => check({ ...app, files: { ...app.files, [key]: "invalid" } }),
      /Unexpected browser path|Duplicate path/);
  }
});
