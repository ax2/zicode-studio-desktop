import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { appNames, sourceApp } from "./studio-app.mjs";
import { repositories } from "./release-issue-policy.mjs";

const gitFiles = (args, input) => execFileSync("git", args, {
  input, encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
}).split("\0").filter(Boolean);
const tracked = new Set(gitFiles(["ls-files", "--cached", "-z"]).map(path => path.toLowerCase()));

test("all applications have matching release and issue repositories", () => {
  assert.deepEqual(appNames.map(name => sourceApp(name).repo).sort(), repositories.slice(1).sort());
  assert.equal(sourceApp("tools").repo, "ax2/zicode-tools");
});

test("a PR that reintroduces any app or SDK source triggers the desktop checks", () => {
  const workflow = parse(readFileSync(".github/workflows/studio-app-checks.yml", "utf8"));
  const patterns = workflow.on.pull_request.paths;
  const sdkPaths = Object.keys(JSON.parse(readFileSync("studio-sdk.files.json", "utf8")));
  const paths = [".gitignore", "package.json", "studio-sdk.lock.json", "studio-sdk.files.json",
    "scripts/studio-sdk.mjs", "frontend/src/features/quickTools/QuickToolLinks.tsx", ...sdkPaths];
  assert.deepEqual(sdkPaths.filter(path => tracked.has(path.toLowerCase())), []);
  for (const name of appNames) {
    const app = sourceApp(name);
    paths.push(app.lock, ...Object.keys(app.verify().files).map(app.destination));
  }
  assert.deepEqual(paths.filter(path => !patterns.some(glob => posix.matchesGlob(path, glob))), []);
});

for (const name of appNames) {
  const app = sourceApp(name);
  test(name + " is restored from its lock, with no app sources in the desktop index", t => {
    assert.ok(tracked.has(app.lock));
    const release = app.verify();
    const paths = Object.keys(release.files).map(app.destination);
    const ownFolders = [app.ui + "/"];
    if (name === "tools") ownFolders.push("frontend/src/features/quickTools/");
    const overlap = [...tracked].filter(file => ownFolders.some(folder => file.startsWith(folder.toLowerCase())));
    assert.deepEqual(overlap, [], "Desktop tracks files inside an application directory");
    assert.deepEqual(paths.filter(path => tracked.has(path.toLowerCase())), [], "Desktop tracks restored sources");
    const ignored = new Set(gitFiles(["check-ignore", "--no-index", "-z", "--stdin"], paths.join("\0") + "\0"));
    assert.deepEqual(paths.filter(path => !ignored.has(path)), [], "Restored sources must be ignored");
    t.diagnostic(name + " " + release.version + " · " + paths.length + " restored files · 0 tracked");
  });
}
