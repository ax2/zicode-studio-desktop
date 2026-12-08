import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planWindowsReleaseTests } from "./windows-release-test-plan.mjs";

const frontend = "frontend/src/features/blog";
const rust = "src-tauri/src/blog_workspace";
const script = fileURLToPath(new URL("./windows-release-test-plan.mjs", import.meta.url));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "studio-release-plan-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", [
      "-c", "user.name=Release fixture", "-c", "user.email=release@example.invalid",
      "-c", "commit.gpgsign=false", ...args,
    ], { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const write = (path, content = path) => {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "Release fixture");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  for (const path of [
    `${frontend}/Blog.test.tsx`, `${frontend}/LocalSiteBuild.test.tsx`, `${frontend}/article.test.ts`,
    `${rust}.rs`, `${rust}/astro_build/tests.rs`,
  ]) write(path);
  const base = commit();
  const plan = (baseline, candidate, forceFull = false) =>
    planWindowsReleaseTests({ cwd, baseline, candidate, forceFull });
  return { cwd, git, write, commit, base, plan };
}

test("diverged releases compare exact trees and select the fixed cross-layer Blog tests", t => {
  const { cwd, git, write, commit, base, plan } = fixture(t);
  const old = `${frontend}/旧 草稿.tsx`;
  const next = `${frontend}/新 草稿.tsx`;
  git("switch", "-qc", "public-release");
  write(old, "draft");
  const baseline = commit();
  git("switch", "-q", "main");
  write(next, "draft");
  write(`${rust}/local_publish.rs`);
  const candidate = commit();
  assert.equal(git("merge-base", baseline, candidate), base);

  // Neither HEAD nor the working tree is the frozen candidate.
  git("switch", "-q", "public-release");
  write("bun.lock");
  assert.deepEqual(plan(baseline, candidate), {
    schemaVersion: 1,
    mode: "targeted",
    baselineCommit: baseline,
    candidateCommit: candidate,
    reasons: [{ code: "mapped-module-only" }],
    changes: [
      { status: "A", path: next },
      { status: "D", path: old },
      { status: "A", path: `${rust}/local_publish.rs` },
    ],
    modules: ["blog"],
    tests: ["blog.frontend", "blog.rust", "blog.windows-astro-publication"],
  });
  const cli = spawnSync(process.execPath, [script, "--baseline", baseline, "--candidate", candidate, "--full"], {
    cwd, encoding: "utf8", windowsHide: true,
  });
  assert.equal(cli.status, 0, cli.stderr);
  const forced = JSON.parse(cli.stdout);
  assert.deepEqual(forced, plan(baseline, candidate, true));
  assert.deepEqual(forced.reasons, [{ code: "forced-full" }]);
  assert.deepEqual(forced.tests, ["release.full"]);
});

test("shared host, dependency and workflow changes select full alongside a mapped change", t => {
  const { write, commit, base, plan } = fixture(t);
  write(`${frontend}/Blog.tsx`);
  for (const path of ["src-tauri/src/host_server.rs", "bun.lock", ".github/workflows/release.yml"]) write(path);
  const result = plan(base, commit());
  assert.equal(result.mode, "full");
  assert.deepEqual(result.modules, ["blog"]);
  assert.deepEqual(result.tests, ["release.full"]);
  assert.deepEqual(result.reasons, [
    { code: "shared-or-platform-change", path: ".github/workflows/release.yml" },
    { code: "shared-or-platform-change", path: "bun.lock" },
    { code: "shared-or-platform-change", path: "src-tauri/src/host_server.rs" },
  ]);
});

test("moving an unmapped file into Blog still classifies its old location", t => {
  const { git, write, commit, plan } = fixture(t);
  const old = "frontend/src/features/mail/previous.tsx";
  write(old);
  const baseline = commit();
  git("config", "diff.renames", "true");
  git("mv", old, `${frontend}/Previous.tsx`);
  const result = plan(baseline, commit());
  assert.equal(result.mode, "full");
  assert.deepEqual(result.reasons, [{ code: "unmapped-change", path: old }]);
  assert.deepEqual(result.changes, [
    { status: "A", path: `${frontend}/Previous.tsx` },
    { status: "D", path: old },
  ]);
});

test("candidate without a fixed test path cannot get a targeted plan", t => {
  const { git, commit, base, plan } = fixture(t);
  const path = `${frontend}/LocalSiteBuild.test.tsx`;
  git("rm", path);
  const result = plan(base, commit());
  assert.equal(result.mode, "full");
  assert.deepEqual(result.reasons, [{ code: "missing-mapped-test-source", path }]);
});

test("a mode-only change at a mapped path uses the full gate", t => {
  const { git, base, plan } = fixture(t);
  const path = `${rust}.rs`;
  git("update-index", "--chmod=+x", path);
  git("commit", "-qm", "Change file mode");
  const result = plan(base, git("rev-parse", "HEAD"));
  assert.equal(result.mode, "full");
  assert.deepEqual(result.reasons, [{ code: "file-type-or-mode-change", path }]);
});

test("missing, non-commit and non-exact source identities cannot narrow the release", t => {
  const { git, base, plan } = fixture(t);
  git("tag", "-a", "-m", "Public", "v1.2.3");
  const tagObject = git("rev-parse", "v1.2.3");
  for (const input of [undefined, "a".repeat(40), "0".repeat(40), tagObject, "v1.2.3", base.slice(0, 8)]) {
    const result = plan(input, base);
    assert.equal(result.mode, "full");
    assert.equal(result.baselineCommit, null);
    assert.equal(result.changes, null);
    assert.deepEqual(result.reasons, [{ code: "unverified-baseline" }]);
  }
  assert.deepEqual(plan(base, "HEAD").reasons, [{ code: "unverified-candidate" }]);
  assert.deepEqual(plan(base, base).reasons, [{ code: "empty-diff" }]);
});

test("an exact commit with a missing tree cannot appear as an empty or scoped diff", t => {
  const { git, write, base, plan } = fixture(t);
  write("commit-object", [
    `tree ${"a".repeat(40)}`,
    "author Fixture <release@example.invalid> 1700000000 +0000",
    "committer Fixture <release@example.invalid> 1700000000 +0000",
    "",
    "Commit with an unavailable tree",
    "",
  ].join("\n"));
  const candidate = git("hash-object", "-t", "commit", "-w", "commit-object");
  const result = plan(base, candidate);
  assert.equal(result.candidateCommit, candidate);
  assert.equal(result.changes, null);
  assert.deepEqual(result.reasons, [{ code: "unreadable-diff" }]);
  assert.deepEqual(result.tests, ["release.full"]);
});
