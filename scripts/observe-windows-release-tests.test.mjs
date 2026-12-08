import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { observeWindowsReleaseTests } from "./observe-windows-release-tests.mjs";
import { releaseRepository } from "./windows-release-baseline.mjs";

const script = fileURLToPath(new URL("./observe-windows-release-tests.mjs", import.meta.url));
function command(cwd, args) {
  const result = spawnSync("git", [
    "-c", "user.name=Release fixture", "-c", "user.email=release@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

test("checks the pinned candidate and fetched tag object and commit before planning", async t => {
  const root = mkdtempSync(join(tmpdir(), "studio-release-observer-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const cwd = join(root, "candidate");
  mkdirSync(join(source, "src-tauri"), { recursive: true });
  const git = (...args) => command(source, args);
  git("init", "-q", "-b", "main");
  const commitVersion = version => {
    writeFileSync(join(source, "src-tauri", "tauri.conf.json"), JSON.stringify({ version }));
    git("add", "-A");
    git("commit", "-qm", version);
    return git("rev-parse", "HEAD");
  };
  const commit = commitVersion("0.8.6");
  git("tag", "-a", "-m", "Public", "v0.8.6");
  const refSha = git("rev-parse", "refs/tags/v0.8.6");
  const candidateCommit = commitVersion("0.8.8");
  const sourceUrl = pathToFileURL(source).href;
  command(root, ["clone", "--quiet", "--depth=1", "--no-tags", sourceUrl, cwd]);

  const ref = "refs/tags/v0.8.6";
  const baseline = { tag: "v0.8.6", ref, refSha, commit, releaseId: 789 };
  const inputs = { repository: releaseRepository, targetTag: "v0.8.8", candidateCommit, candidateVersion: "0.8.8", cwd };
  const fetches = [];
  const runGit = (path, args) => {
    if (args[0] !== "fetch") return command(path, args);
    fetches.push(args);
    assert.deepEqual(args, [
      "fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance",
      `https://github.com/${releaseRepository}.git`, ref,
    ]);
    return command(path, [...args.slice(0, -2), sourceUrl, ref]);
  };
  const resolve = async () => ({ baseline });
  const observe = (input = inputs, resolveBaseline = resolve, gitRunner = runGit) =>
    observeWindowsReleaseTests(input, { resolveBaseline, runGit: gitRunner });

  const success = await observe();
  assert.equal(success.reason, "plan-recorded");
  assert.equal(success.effectiveGate, "full");
  assert.equal(success.plan.baselineCommit, commit);
  assert.equal(success.plan.candidateCommit, candidateCommit);
  assert.deepEqual(success.plan.reasons, [{ code: "shared-or-platform-change", path: "src-tauri/tauri.conf.json" }]);
  assert.equal(command(cwd, ["tag", "--list"]), "");
  assert.equal(command(cwd, ["rev-parse", "HEAD"]), candidateCommit);

  const invalid = await observe({ ...inputs, candidateCommit: commit }, () => assert.fail("looked up baseline before validating candidate"));
  assert.equal(invalid.reason, "candidate-source-mismatch");
  assert.equal(fetches.length, 1);

  const moved = await observe(inputs, async () => ({ baseline: { ...baseline, refSha: candidateCommit } }));
  assert.equal(moved.reason, "baseline-source-mismatch");
  assert.equal(moved.proposedMode, "full");
  assert.equal(moved.plan, null);
  const wrongCommit = await observe(inputs, async () => ({ baseline: { ...baseline, commit: candidateCommit } }));
  assert.equal(wrongCommit.reason, "baseline-source-mismatch");

  const failed = await observe(inputs, resolve, (path, args) => args[0] === "fetch" ? null : runGit(path, args));
  assert.equal(failed.reason, "baseline-ref-fetch-failed");
  const absent = await observe(inputs, async () => ({ reason: "no-previous-stable-windows-release" }));
  assert.equal(absent.reason, "no-previous-stable-windows-release");
  assert.equal(absent.effectiveGate, "full");
});

test("the CLI writes an observation-only job summary even when the target is unsupported", t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-release-summary-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const summary = join(cwd, "summary.md");
  const result = spawnSync(process.execPath, [script], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_REPOSITORY: releaseRepository,
      RELEASE_TAG: "v0.8.8-beta",
      GITHUB_STEP_SUMMARY: summary,
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.reason, "unsupported-target-version");
  assert.equal(report.effectiveGate, "full");
  assert.match(readFileSync(summary, "utf8"), /observation only[\s\S]*"proposedMode": "full"/);
});
