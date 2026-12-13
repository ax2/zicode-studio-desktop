import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runWindowsReleaseTestCommand } from "./windows-release-test-commands.mjs";
import { runWindowsReleaseTestTrial } from "./run-windows-release-test-trial.mjs";
import { runWindowsReleaseTests } from "./run-windows-release-tests.mjs";
import { compareWindowsReleaseTestScopes } from "./compare-windows-release-test-scopes.mjs";
import { blogFrontendTestFiles, mailFrontendTestFiles, notesFrontendTestFiles, planWindowsReleaseTests } from "./windows-release-test-plan.mjs";

const astro = "blog_workspace::astro_build::tests::real_verified_windows_astro_build_and_local_publication";
const cargo = [
  "test", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--bin", "zicode-studio-desktop",
  "--target", "x86_64-pc-windows-msvc", "--color", "never",
];
const outputFileOption = "--outputFile.json=";
const ids = ["blog.frontend", "blog.rust", "blog.windows-astro-publication"];
const success = "test result: ok. 1 passed; 0 failed; 0 ignored; 99 filtered out; finished in 0.00s";

function fixture(t, module = "blog") {
  const cwd = mkdtempSync(join(tmpdir(), "studio-release-runner-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const child = spawnSync("git", [
      "-c", "user.name=Release fixture", "-c", "user.email=release@example.invalid",
      "-c", "commit.gpgsign=false", ...args,
    ], { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(child.status, 0, child.stderr);
    return child.stdout.trim();
  };
  const write = (path, contents = path) => {
    const destination = join(cwd, path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, contents);
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-qm", "Test source");
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  write(".gitignore", ".cache/\n");
  write(".cargo/config.toml");
  const frontendFiles = module === "mail" ? mailFrontendTestFiles :
    module === "notes" ? notesFrontendTestFiles : blogFrontendTestFiles;
  for (const file of frontendFiles) write(file);
  if (module === "blog") {
    write("src-tauri/src/blog_workspace.rs");
    write("src-tauri/src/blog_workspace/astro_build/tests.rs");
  }
  const baseline = commit();
  write(module === "mail" ? "frontend/src/features/mail/CachedMailSearch.tsx" :
    module === "notes" ? "frontend/src/features/notes/note-markdown-edit.ts" : "frontend/src/features/blog/Article.tsx");
  const candidate = commit();
  const plan = planWindowsReleaseTests({ cwd, baseline, candidate });
  const inputs = { cwd, baseline, candidate, expectedPlatform: "windows-x64", plan };
  const calls = [];
  const run = (input = {}, deps = {}) => runWindowsReleaseTests({ ...inputs, ...input }, {
    env: { ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN: "fixture-toolchain" },
    platform: "win32", arch: "x64", log: () => {},
    spawn(executable, args, options) {
      calls.push({ executable, args, options });
      const output = args.find(arg => arg.startsWith(outputFileOption));
      if (output) writeFrontendReport(output.slice(outputFileOption.length), cwd, frontendFiles);
      const name = args.includes(astro) ? astro : "blog_workspace::tests::fixture";
      const stdout = `test ${name} ... ok\n${success}`;
      return spawnSync(process.execPath, ["-e", "console.log(process.argv[1])", stdout], {
        cwd, encoding: "utf8", windowsHide: true,
      });
    },
    ...deps,
  });
  return { ...inputs, run, calls, write, git, commit };
}

function writeFrontendReport(reportPath, cwd, files = blogFrontendTestFiles) {
  writeFileSync(reportPath, JSON.stringify({
    success: true,
    testResults: files.map(file => ({
      name: join(cwd, file), status: "passed", assertionResults: [{ status: "passed" }],
    })),
  }));
}

test("executes all fixed argument lists and binds a passing receipt to the exact plan, HEAD and platform", t => {
  const { run, calls, plan, candidate, baseline, cwd } = fixture(t);
  const receipt = run();
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.recommendedMode, "targeted");
  assert.equal(receipt.candidateCommit, candidate);
  assert.equal(receipt.baselineCommit, baseline);
  assert.equal(receipt.actualPlatform, "windows-x64");
  assert.equal(receipt.expectedPlatform, "windows-x64");
  assert.deepEqual(receipt.plan, plan);
  assert.equal(receipt.planSha256, createHash("sha256").update(JSON.stringify(plan)).digest("hex"));
  assert.deepEqual(receipt.results.map(r => [r.id, r.status, r.passedTests]), ids.map((id, i) => [id, "passed", i === 0 ? 3 : 1]));
  for (const row of receipt.results) assert.ok(Number.isInteger(row.elapsedMs) && row.elapsedMs >= 0);
  assert.ok(receipt.elapsedMs >= receipt.results[0].elapsedMs);
  assert.deepEqual(calls.map(call => call.executable), [process.execPath, "cargo", "cargo"]);
  assert.deepEqual(calls[0].args.slice(0, -1), [
    "./node_modules/vitest/vitest.mjs", "run", ...blogFrontendTestFiles, "--reporter=default", "--reporter=json",
  ]);
  assert.deepEqual(calls[1].args, [...cargo, "blog_workspace::", "--", "--format", "pretty"]);
  assert.deepEqual(calls[2].args, [...cargo, astro, "--", "--ignored", "--exact", "--format", "pretty"]);
  assert.ok(calls.every(call => call.options.cwd === cwd && !call.options.shell && call.options.env.RUST_TEST_THREADS === "2"));
});

test("refuses an altered or incomplete plan, a different candidate or baseline, and unavailable platforms", t => {
  const { run, calls, plan, baseline, candidate } = fixture(t);
  for (const [change, deps, reason] of [
    [{ plan: { ...plan, tests: [...ids, "echo user-supplied"] } }, {}, "plan-mismatch"],
    [{ plan: { ...plan, tests: ids.slice(0, 2) } }, {}, "plan-mismatch"],
    [{ plan: { ...plan, args: ["user-supplied"] } }, {}, "plan-mismatch"],
    [{ plan: undefined }, {}, "invalid-plan"],
    [{ candidate: baseline }, {}, "candidate-head-mismatch"],
    [{ baseline: candidate }, {}, "plan-mismatch"],
    [{ expectedPlatform: "linux-x64" }, {}, "target-platform-unavailable"],
    [{}, { arch: "arm64" }, "target-platform-unavailable"],
  ]) {
    const receipt = run(change, deps);
    assert.equal(receipt.reason, reason);
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.recommendedMode, "full");
    assert.deepEqual(receipt.results, []);
  }
  assert.deepEqual(calls, []);
});

test("a verified full plan recommends the existing full gate without executing commands", t => {
  const { run, calls, cwd, candidate, baseline } = fixture(t);
  const plan = planWindowsReleaseTests({ cwd, candidate, baseline, forceFull: true });
  const receipt = run({ plan });
  assert.deepEqual(receipt.plan, plan);
  assert.equal(receipt.reason, "full-plan-required");
  assert.equal(receipt.recommendedMode, "full");
  assert.deepEqual(calls, []);
});

test("rejects dirty, hidden-index and changed-during-run checkouts", t => {
  const { run, calls, write, git } = fixture(t);
  const testFile = blogFrontendTestFiles[0];
  write(testFile, "edited test");
  assert.equal(run().reason, "candidate-worktree-not-clean");
  git("update-index", "--assume-unchanged", testFile);
  assert.equal(run().reason, "candidate-worktree-not-clean");
  assert.deepEqual(calls, []);
  git("update-index", "--no-assume-unchanged", testFile);
  git("restore", testFile);
  const receipt = run({}, {
    spawn() {
      write(testFile, "edited by test");
      return { status: 1, signal: null };
    },
  });
  assert.equal(receipt.reason, "candidate-worktree-not-clean");
  assert.deepEqual(receipt.results.map(r => r.status), ["failed", "not-run", "not-run"]);
  assert.equal(receipt.recommendedMode, "full");
});

test("scope comparison carries the release sparse checkout policy into both targeted runs", async t => {
  const { cwd, git, baseline, candidate, plan, run, calls } = fixture(t, "notes");
  git("sparse-checkout", "set", "--no-cone", "/*", "!/.cargo/config.toml");
  const compare = () => compareWindowsReleaseTestScopes(
    { cwd, candidateCommit: candidate, releaseWorkflow: true },
    {
      platform: "win32", arch: "x64",
      inspectAccount: () => ({ status: "verified", administratorGroupMember: false }),
      observe: async () => ({ baseline: { commit: baseline }, plan }),
      executeTargeted: input => run(input),
      executeFull: () => ({ status: "passed", reportSuccess: true, testFiles: 50, passedTests: 90,
        passedTestsByFile: Object.fromEntries(notesFrontendTestFiles.map(file => [file, 1])),
        passedFileNames: notesFrontendTestFiles, failedFileNames: [] }),
    },
  );
  const result = await compare();
  assert.equal(result.status, "passed", JSON.stringify(result.targetedRuns));
  assert.equal(calls.length, 2);
  git("sparse-checkout", "set", "--no-cone", "/*", "!/.cargo/config.toml", `!/${notesFrontendTestFiles[0]}`);
  const invalid = await compare();
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.targetedRuns[0].reason, "candidate-worktree-not-clean");
  assert.equal(calls.length, 2);
});

test("the release workflow allows only its exact sparse mirror omission", t => {
  const { run, git, write, cwd } = fixture(t);
  git("sparse-checkout", "set", "--no-cone", "/*", "!/.cargo/config.toml");
  assert.equal(run().reason, "candidate-worktree-not-clean");
  assert.equal(run({ releaseWorkflow: true }).status, "passed");
  rmSync(join(cwd, blogFrontendTestFiles[0]));
  git("update-index", "--skip-worktree", blogFrontendTestFiles[0]);
  assert.equal(run({ releaseWorkflow: true }).reason, "candidate-worktree-not-clean");
  git("update-index", "--no-skip-worktree", blogFrontendTestFiles[0]);
  git("restore", blogFrontendTestFiles[0]);
  write(".cargo/config.toml", "unapproved mirror");
  assert.equal(run({ releaseWorkflow: true }).reason, "candidate-worktree-not-clean");
});

test("the trial binds trusted observation and verified execution, allowing no fallback after a real failure", async t => {
  const { run, baseline, candidate, plan, calls, git } = fixture(t);
  git("sparse-checkout", "set", "--no-cone", "/*", "!/.cargo/config.toml");
  const cwd = mkdtempSync(join(tmpdir(), "studio-release-astro-fixture-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    "bun.exe", "bun.lock", "node_modules/astro/astro.js", "node_modules/@esbuild/win32-x64/esbuild.exe",
  ]) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  const inputs = {
    repository: "ax2/zicode-studio-desktop", targetTag: "v0.8.8",
    candidateCommit: candidate, candidateVersion: "0.8.8", workflowCommit: baseline, releaseWorkflow: true,
  };
  const observation = { baseline: { commit: baseline, tag: "v0.8.7" }, plan, reason: "plan-recorded" };
  const trial = (env, overrides = {}, report = observation) => runWindowsReleaseTestTrial(inputs, {
    observe: async args => {
      assert.equal(args.candidateCommit, candidate);
      return report;
    },
    execute: (args, options) => run(args, { ...options, log: () => {}, ...overrides }),
    env,
  });
  const fullPlan = { ...plan, mode: "full", reasons: [{ code: "shared-or-platform-change", path: ".github/a.yml" }] };
  const full = await trial({}, {}, { ...observation, plan: fullPlan });
  assert.equal(full.mode, "full");
  assert.equal(full.reason, "full-plan-required");
  assert.deepEqual(full.observation.plan.reasons, fullPlan.reasons);
  assert.equal(full.planSha256, createHash("sha256").update(JSON.stringify(fullPlan)).digest("hex"));
  const noBaseline = await trial({}, {}, { baseline: null, plan: null, reason: "baseline-ref-fetch-failed" });
  assert.equal(noBaseline.mode, "full");
  assert.equal(noBaseline.reason, "baseline-ref-fetch-failed");
  const mismatch = await trial({}, {}, { baseline: null, plan: null, reason: "candidate-source-mismatch" });
  assert.equal(mismatch.mode, "failed");
  const unavailable = await trial({ ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN: join(cwd, "missing") });
  assert.equal(unavailable.mode, "full");
  assert.equal(unavailable.reason, "astro-toolchain-unavailable");
  assert.deepEqual(unavailable.execution.results, []);
  assert.deepEqual(calls, []);
  const env = { ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN: cwd, GITHUB_OUTPUT: "do-not-expose" };
  const pass = await trial(env);
  assert.equal(pass.mode, "targeted");
  assert.equal(pass.candidateCommit, candidate);
  assert.equal(pass.planSha256, pass.execution.planSha256);
  assert.equal(pass.execution.results.length, 3);
  assert.ok(calls.every(call => !Object.hasOwn(call.options.env, "GITHUB_OUTPUT")));
  const failure = await trial(env, { spawn: () => ({ status: 101, signal: null }) });
  assert.equal(failure.mode, "failed");
  assert.equal(failure.reason, "targeted-tests-not-passed");
  assert.ok(failure.execution.results.every(result => result.exitCode === 101));
});

test("the Mail trial runs exactly the thirteen fixed frontend files without an Astro toolchain", async t => {
  const { cwd, baseline, candidate, plan, run, calls } = fixture(t, "mail");
  const receipt = await runWindowsReleaseTestTrial({ candidateCommit: candidate }, {
    observe: async () => ({ baseline: { commit: baseline }, plan, reason: "plan-recorded" }),
    execute: (args, options) => run(args, options),
    env: { GITHUB_OUTPUT: "do-not-expose" },
  });
  assert.equal(receipt.mode, "targeted");
  assert.deepEqual(receipt.execution.results.map(result => [result.id, result.passedTests]), [["mail.frontend", 13]]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].executable, process.execPath);
  assert.equal(calls[0].options.cwd, cwd);
  assert.equal(calls[0].options.shell, false);
  assert.ok(!Object.hasOwn(calls[0].options.env, "GITHUB_OUTPUT"));
  assert.deepEqual(calls[0].args.slice(0, -1), [
    "./node_modules/vitest/vitest.mjs", "run", ...mailFrontendTestFiles, "--reporter=default", "--reporter=json",
  ]);
  assert.match(calls[0].args.at(-1), /^--outputFile\.json=/);
});

test("the Notes trial executes its fixed Notes and sync UI inventory", t => {
  const { baseline, candidate, run, calls } = fixture(t, "notes");
  const receipt = run();
  assert.equal(receipt.status, "passed");
  assert.deepEqual(receipt.results.map(result => [result.id, result.passedTests]), [
    ["notes.frontend", notesFrontendTestFiles.length],
  ]);
  assert.equal(receipt.baselineCommit, baseline);
  assert.equal(receipt.candidateCommit, candidate);
  assert.deepEqual(calls[0].args.slice(0, -1), [
    "./node_modules/vitest/vitest.mjs", "run", ...notesFrontendTestFiles, "--reporter=default", "--reporter=json",
  ]);
});

test("a proposed Mail command change or a missing Mail test result cannot pass", t => {
  const { cwd, run, calls, plan } = fixture(t, "mail");
  assert.equal(run({ plan: { ...plan, args: ["--arbitrary"] } }).reason, "plan-mismatch");
  assert.equal(calls.length, 0);
  const receipt = run({}, {
    spawn(_executable, args) {
      const output = args.find(arg => arg.startsWith(outputFileOption));
      writeFrontendReport(output.slice(outputFileOption.length), cwd, mailFrontendTestFiles.slice(1));
      return { status: 0, stdout: "" };
    },
  });
  assert.equal(receipt.recommendedMode, "full");
  assert.deepEqual(receipt.results.map(result => result.reason), ["incomplete-test-result"]);
});

test("zero tests, a missing frontend file result and an unavailable Astro fixture cannot pass", t => {
  const { run, cwd } = fixture(t);
  const receipt = run({}, {
    env: { RUST_TEST_THREADS: "3" },
    spawn(_executable, args) {
      const output = args.find(arg => arg.startsWith(outputFileOption));
      if (output) writeFrontendReport(output.slice(outputFileOption.length), cwd, blogFrontendTestFiles.slice(1));
      return { status: 0, stdout: success.replace("1 passed", "0 passed") };
    },
  });
  assert.deepEqual(receipt.results.map(r => r.reason), [
    "incomplete-test-result", "incomplete-test-result", "astro-toolchain-unavailable",
  ]);
  assert.equal(receipt.rustTestThreads, "3");
  assert.equal(receipt.recommendedMode, "full");
});

test("Rust and Astro receipts require unique in-scope pretty results matching one summary", () => {
  const run = (stdout, id = "blog.rust") => runWindowsReleaseTestCommand(id, {
    env: { ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN: "fixture" },
    spawn: () => ({ status: 0, stdout }), log: () => {},
  });
  const ok = "test blog_workspace::tests::loads ... ok";
  const ignored = `test ${astro} ... ignored, requires the pinned Windows offline Astro toolchain`;
  const mixed = success.replace("0 ignored", "1 ignored");
  assert.equal(run([ok, ignored, mixed].join("\r\n")).passedTests, 1);
  for (const rows of [
    [success], [ok, mixed], [ok, ignored, success], [ok, success, "test result: FAILED."],
    [ok, ok, success.replace("1 passed", "2 passed")],
    ["test another::loads ... ok", success], [ok, "test blog_workspace::tests::writes ... FAILED", success],
  ]) assert.equal(run(rows.join("\n")).reason, "incomplete-test-result");
  const native = `test ${astro} ... ok`;
  assert.equal(run([native, success].join("\n"), ids[2]).passedTests, 1);
  for (const rows of [[ok, success], [native, ok, success], [native, ignored, mixed]]) {
    assert.equal(run(rows.join("\n"), ids[2]).reason, "incomplete-test-result");
  }
});

test("preserves failure codes and rejects zero-exit Astro output without the exact native test", t => {
  const { run } = fixture(t);
  const receipt = run({}, {
    spawn(executable, args) {
      if (executable !== "cargo") return { error: { code: "ENOENT" } };
      if (args.includes(astro)) return { status: 0, stdout: success };
      return { status: 101, signal: null };
    },
  });
  assert.equal(receipt.status, "failed");
  assert.deepEqual(receipt.results.map(r => [r.reason, r.exitCode]), [
    ["command-unavailable", null], ["command-failed", 101], ["incomplete-test-result", 0],
  ]);
});

test("the CLI emits JSON and exits nonzero when its plan file cannot be read", t => {
  const { cwd, candidate, baseline } = fixture(t);
  const script = fileURLToPath(new URL("./run-windows-release-tests.mjs", import.meta.url));
  const child = spawnSync(process.execPath, [
    script, "--candidate", candidate, "--baseline", baseline, "--platform", "windows-x64", "--plan", "missing.json",
  ], { cwd, encoding: "utf8", windowsHide: true });
  assert.equal(child.status, 1, child.stderr);
  const expected = process.platform === "win32" && process.arch === "x64" ? "invalid-plan" : "target-platform-unavailable";
  const receipt = JSON.parse(child.stdout);
  assert.equal(receipt.reason, expected);
  assert.equal(receipt.recommendedMode, "full");
});
