import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { notesFrontendTestFiles } from "./windows-release-test-plan.mjs";
import { compareWindowsReleaseTestScopes, inspectWindowsAccountContext, isReceiptOutsideCheckout, runFullVitest } from "./compare-windows-release-test-scopes.mjs";

function notesCounts() {
  return Object.fromEntries(notesFrontendTestFiles.map((file, i) => [file, i ? 1 : 335 - notesFrontendTestFiles.length]));
}

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "studio-scope-comparison-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => {
    const result = spawnSync("git", [
      "-c", "user.name=Scope fixture", "-c", "user.email=scope@example.invalid", "-c", "commit.gpgsign=false", ...args,
    ], { cwd, encoding: "utf8", windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git("init", "-q", "-b", "main");
  writeFileSync(join(cwd, "source.txt"), "frozen source");
  git("add", "source.txt");
  git("commit", "-qm", "baseline");
  const baselineCommit = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "source.txt"), "frozen candidate");
  git("add", "source.txt");
  git("commit", "-qm", "frozen candidate");
  const candidateCommit = git("rev-parse", "HEAD");
  const plan = { schemaVersion: 1, candidateCommit, mode: "targeted", modules: ["notes"], tests: ["notes.frontend"] };
  return { cwd, candidateCommit, baselineCommit, plan };
}

function dependencies({ baselineCommit, plan, targetedStatuses = ["passed", "passed"], fullStatus = "passed", mutate = null }) {
  let index = 0;
  return {
    platform: "win32",
    arch: "x64",
    inspectAccount: () => ({ status: "verified", administratorGroupMember: false }),
    env: { GITHUB_OUTPUT: "must-not-leak" },
    observe: async ({ candidateCommit }) => ({
      baseline: { commit: baselineCommit }, plan: { ...plan, candidateCommit }, reason: "plan-recorded",
    }),
    executeTargeted: (input) => {
      const runIndex = index++;
      const status = targetedStatuses[runIndex];
      return {
        status,
        reason: status === "passed" ? "targeted-tests-passed" : "targeted-tests-not-passed",
        planSha256: createHash("sha256").update(JSON.stringify(input.plan)).digest("hex"),
        results: [{ passedTests: 334, passedTestsByFile: notesCounts() }],
        elapsedMs: runIndex === 0 ? 12000 : 14000,
      };
    },
    executeFull: () => {
      mutate?.();
      return { status: fullStatus, reportSuccess: fullStatus === "passed", failedFileNames: [],
        passedTestsByFile: notesCounts(),
        passedFileNames: notesFrontendTestFiles, elapsedMs: 210000, testFiles: 620, passedTests: 4480 };
    },
  };
}

test("Windows identity probe uses the Administrators SID and fails closed when unverifiable", () => {
  const probe = (stdout, status = 0) => inspectWindowsAccountContext({
    platform: "win32", systemRoot: tmpdir(), spawn: () => ({ status, stdout }),
  });
  const everyone = '"Everyone","Well-known group","S-1-1-0","Enabled"';
  const admin = '"Administrators","Alias","S-1-5-32-544","Group used for deny only"';
  const standard = '"Users, local","Alias","S-1-5-32-545","Enabled"';
  assert.deepEqual(probe([everyone, standard].join("\r\n")), { status: "verified", administratorGroupMember: false });
  assert.deepEqual(probe([everyone, admin].join("\r\n")), { status: "verified", administratorGroupMember: true });
  for (const result of [probe("", 1), probe(""), probe(standard), probe(everyone + "\ninvalid")]) {
    assert.deepEqual(result, { status: "unverified", administratorGroupMember: null });
  }
});

test("administrator timings are diagnostic only and never hide failed comparisons", async t => {
  const context = fixture(t);
  for (const [last, expected] of [["passed", "diagnostic"], ["failed", "failed"]]) {
    const deps = dependencies({ ...context, targetedStatuses: ["passed", last] });
    deps.inspectAccount = () => ({ status: "verified", administratorGroupMember: true });
    const receipt = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, deps);
    assert.equal(receipt.status, expected);
    assert.equal(receipt.targetedRuns.length, 2);
    assert.equal(receipt.accountContext.administratorGroupMember, true);
  }
});

test("comparison rejects unverified account contexts before running tests", async t => {
  const context = fixture(t);
  for (const [accountContext, expected] of [
    [{ status: "verified", administratorGroupMember: null }, "account-context-unverified"],
    [{ status: "unverified", administratorGroupMember: null }, "account-context-unverified"],
  ]) {
    const deps = dependencies(context);
    let runs = 0;
    deps.inspectAccount = () => accountContext;
    deps.executeTargeted = deps.executeFull = () => { runs++; throw new Error("must not execute"); };
    const receipt = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, deps);
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.reason, expected);
    assert.deepEqual(receipt.accountContext, accountContext);
    assert.equal(runs, 0);
  }
});

test("records two passing targeted runs and a passing full Vitest run for the exact candidate", async t => {
  const context = fixture(t);
  const deps = dependencies(context);
  const planHash = createHash("sha256").update(JSON.stringify(context.plan)).digest("hex");
  deps.executeTargeted = input => ({
    status: "passed", reason: "targeted-tests-passed", planSha256: planHash,
    results: [{ passedTests: 334, passedTestsByFile: notesCounts() }], elapsedMs: input.plan.tests[0] === "notes.frontend" ? 12000 : 0,
  });
  let runs = 0;
  const original = deps.executeTargeted;
  deps.executeTargeted = input => ({ ...original(input), elapsedMs: [12000, 14000][runs++] });
  const receipt = await compareWindowsReleaseTestScopes({
    repository: "ax2/zicode-studio-desktop", targetTag: "v0.8.22", candidateCommit: context.candidateCommit,
    candidateVersion: "0.8.22", cwd: context.cwd,
  }, deps);
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.observation.baseline.commit, context.baselineCommit);
  assert.equal(receipt.planSha256, planHash);
  assert.equal(receipt.comparison.sameCandidate, true);
  assert.equal(receipt.comparison.samePlan, true);
  assert.equal(receipt.comparison.targetedMedianMs, 13000);
  assert.equal(receipt.comparison.targetedPassedTests, 334);
  assert.equal(receipt.comparison.fullPassedTests, 4480);
  assert.equal(receipt.comparison.fullTestFiles, 620);
  assert.deepEqual(receipt.comparison.targetedTestFiles, notesFrontendTestFiles);
  assert.deepEqual(receipt.comparison.missingTargetedFiles, []);

  assert.equal(receipt.comparison.fullSelectedPassedTests, 334);
  const saved = JSON.parse(JSON.stringify(receipt));
  for (const run of [...saved.targetedRuns, saved.fullRun]) assert.deepEqual(run.passedTestsByFile, notesCounts());
  const full = deps.executeFull();
  for (const delta of [-1, 1]) {
    runs = 0;
    const passedTestsByFile = { ...full.passedTestsByFile };
    passedTestsByFile[notesFrontendTestFiles[0]] += delta;
    deps.executeFull = () => ({ ...full, passedTestsByFile });
    const mismatch = await compareWindowsReleaseTestScopes(context, deps);
    assert.equal(mismatch.status, "failed");
    assert.equal(mismatch.comparison.fullSelectedPassedTests, 334 + delta);
  }
  runs = 0;
  const swapped = notesCounts();
  swapped[notesFrontendTestFiles[0]]--;
  swapped[notesFrontendTestFiles[1]]++;
  deps.executeFull = () => ({ ...full, passedTestsByFile: swapped });
  const shifted = await compareWindowsReleaseTestScopes(context, deps);
  assert.equal(shifted.status, "failed");
  assert.deepEqual(shifted.comparison.mismatchedFiles, notesFrontendTestFiles.slice(0, 2));
  runs = 0;
  deps.executeFull = () => ({ ...full, passedFileNames: notesFrontendTestFiles.slice(1) });
  const missing = await compareWindowsReleaseTestScopes(context, deps);
  assert.equal(missing.status, "failed");
  assert.equal(missing.comparison.samePlan, true);
  assert.equal(missing.comparison.targetedPassedTests, 334);
  assert.deepEqual(missing.comparison.missingTargetedFiles, [notesFrontendTestFiles[0]]);
});

test("identifies missing legacy counts and invalid individual runs without reporting false mismatches", async t => {
  const context = fixture(t);
  for (const legacy of [true, false]) {
    const deps = dependencies(context);
    const { executeTargeted, executeFull } = deps;
    let index = 0;
    deps.executeTargeted = input => {
      const run = executeTargeted(input);
      if (legacy) delete run.results[0].passedTestsByFile;
      else run.results[0].passedTestsByFile[notesFrontendTestFiles[index++]] = 0;
      return run;
    };
    deps.executeFull = () => {
      const full = executeFull();
      if (legacy) delete full.passedTestsByFile;
      else delete full.passedTestsByFile[notesFrontendTestFiles[2]];
      return full;
    };
    const receipt = await compareWindowsReleaseTestScopes(context, deps);
    assert.equal(receipt.status, "failed");
    assert.equal(receipt.reason, "scope-comparison-file-counts-missing-or-invalid");
    assert.deepEqual(receipt.comparison.mismatchedFiles, []);
    assert.deepEqual(receipt.comparison.missingOrInvalidCounts, {
      targetedFirst: legacy ? notesFrontendTestFiles : [notesFrontendTestFiles[0]],
      targetedLast: legacy ? notesFrontendTestFiles : [notesFrontendTestFiles[1]],
      full: legacy ? notesFrontendTestFiles : [notesFrontendTestFiles[2]],
    });
  }
});

test("refuses a full or unsupported plan without running either comparison", async t => {
  const context = fixture(t);
  const deps = dependencies(context);
  let runs = 0;
  deps.executeTargeted = deps.executeFull = () => { runs++; throw new Error("must not execute"); };
  const receipt = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, {
    ...deps, observe: async () => ({ baseline: { commit: context.baselineCommit }, plan: { ...context.plan, mode: "full", tests: ["release.full"] } }),
  });
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.reason, "comparison-requires-fixed-mail-or-notes-frontend-plan");
  assert.equal(runs, 0);
});

test("a failing targeted run or full run cannot produce a passing comparison", async t => {
  const context = fixture(t);
  const failingTargeted = dependencies({ ...context, targetedStatuses: ["failed", "passed"] });
  const receipt = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, failingTargeted);
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.reason, "scope-comparison-evidence-incomplete");

  const failingFull = dependencies(context);
  failingFull.executeFull = () => ({ status: "failed", elapsedMs: 5000 });
  const second = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, failingFull);
  assert.equal(second.status, "failed");
});

test("candidate drift after full Vitest invalidates the comparison receipt", async t => {
  const context = fixture(t);
  const deps = dependencies(context);
  deps.executeFull = () => {
    writeFileSync(join(context.cwd, "source.txt"), "changed during comparison");
    return { status: "passed", elapsedMs: 5, testFiles: 1, passedTests: 1 };
  };
  const receipt = await compareWindowsReleaseTestScopes({ candidateCommit: context.candidateCommit, cwd: context.cwd }, deps);
  assert.equal(receipt.status, "failed");
  assert.equal(receipt.reason, "candidate-checkout-changed-during-comparison");
});

test("receipt destinations must be new and outside the checkout", t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-scope-receipt-path-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const externalDir = mkdtempSync(join(tmpdir(), "studio-scope-external-"));
  t.after(() => rmSync(externalDir, { recursive: true, force: true }));
  const outside = join(externalDir, "scope-comparison.json");
  assert.equal(isReceiptOutsideCheckout(join(cwd, "inside.json"), cwd), false);
  assert.equal(isReceiptOutsideCheckout(outside, cwd), true);
  assert.equal(isReceiptOutsideCheckout(join(cwd, "relative.json"), cwd), false);
  writeFileSync(outside, "occupied");
  assert.equal(isReceiptOutsideCheckout(outside, cwd), false);
});

test("full Vitest counts skipped files and tests while rejecting an all-skipped report", t => {
  const cwd = mkdtempSync(join(tmpdir(), "studio-vitest-report-test-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const report = {
    success: true,
    testResults: [
      { name: join(cwd, "notes.test.tsx"), status: "passed", assertionResults: [{ status: "passed" }, { status: "skipped" }] },
      { name: join(cwd, "optional.test.tsx"), status: "skipped", assertionResults: [{ status: "pending" }, { status: "skipped" }] },
    ],
  };
  const child = () => ({ status: 0, error: null });
  const mixed = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify(report));
    return child();
  } });
  assert.equal(mixed.status, "passed");
  assert.equal(mixed.testFiles, 2);
  assert.equal(mixed.passedFiles, 1);
  assert.equal(mixed.skippedFiles, 1);
  assert.deepEqual(mixed.passedFileNames, ["notes.test.tsx"]);
  assert.deepEqual(mixed.skippedFileNames, ["optional.test.tsx"]);
  assert.equal(mixed.passedTests, 1);
  assert.deepEqual(mixed.passedTestsByFile, { "notes.test.tsx": 1 });
  assert.equal(mixed.skippedTests, 3);

  const duplicate = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    const file = report.testResults[0];
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify({
      success: true, testResults: [file, { ...file, name: join(cwd, "NOTES.test.tsx") }],
    }));
    return child();
  } });
  assert.equal(duplicate.status, "failed");
  assert.equal(duplicate.reason, "incomplete-test-result");

  const allSkipped = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify({
      success: true, testResults: [{ name: join(cwd, "all-skipped.test.ts"), status: "passed", assertionResults: [{ status: "skipped" }] }],
    }));
    return child();
  } });
  assert.equal(allSkipped.status, "failed");
  assert.equal(allSkipped.passedTests, 0);
  assert.equal(allSkipped.passedFiles, 0);
  assert.equal(allSkipped.skippedFiles, 1);
  assert.equal(allSkipped.reason, "no-passing-tests");

  const failed = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify({
      success: false,
      testResults: [{ name: join(cwd, "broken.test.ts"), status: "failed", assertionResults: [{ status: "failed" }] }],
    }));
    return { status: 1, error: null };
  } });
  assert.equal(failed.status, "failed");
  assert.equal(failed.failedTests, 1);
  assert.deepEqual(failed.failedFileNames, ["broken.test.ts"]);

  const failedFileWithoutFailedAssertions = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify({
      success: true,
      testResults: [{ name: join(cwd, "failed-status.test.ts"), status: "failed", assertionResults: [{ status: "skipped" }] }],
    }));
    return { status: 0, error: null };
  } });
  assert.equal(failedFileWithoutFailedAssertions.status, "failed");
  assert.equal(failedFileWithoutFailedAssertions.failedTests, 0);
  assert.deepEqual(failedFileWithoutFailedAssertions.failedFileNames, ["failed-status.test.ts"]);
  assert.equal(failedFileWithoutFailedAssertions.reason, "tests-failed");

  const unsuccessfulReport = runFullVitest({ cwd, env: {}, spawn: (_exe, args) => {
    const output = args.find(arg => arg.startsWith("--outputFile.json="));
    writeFileSync(output.slice("--outputFile.json=".length), JSON.stringify({
      success: false,
      testResults: [{ name: join(cwd, "report-failed.test.ts"), status: "passed", assertionResults: [{ status: "passed" }] }],
    }));
    return { status: 0, error: null };
  } });
  assert.equal(unsuccessfulReport.status, "failed");
  assert.equal(unsuccessfulReport.reason, "vitest-reported-failure");
});
