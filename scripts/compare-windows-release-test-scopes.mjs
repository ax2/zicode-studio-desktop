import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { observeWindowsReleaseTests } from "./observe-windows-release-tests.mjs";
import { runWindowsReleaseTests } from "./run-windows-release-tests.mjs";
import { exactSha } from "./windows-release-baseline.mjs";
import { mailFrontendTestFiles, notesFrontendTestFiles } from "./windows-release-test-plan.mjs";

const targetableTests = new Map([
  ["mail.frontend", mailFrontendTestFiles],
  ["notes.frontend", notesFrontendTestFiles],
]);

function checkoutIsClean(cwd, candidate) {
  const head = spawnSync("git", ["rev-parse", "--verify", "HEAD^{commit}"], { cwd, encoding: "utf8", windowsHide: true });
  const status = spawnSync("git", ["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=none"], {
    cwd, encoding: "utf8", windowsHide: true,
  });
  return head.status === 0 && head.stdout.trim() === candidate && status.status === 0 && status.stdout === "";
}

export function parseVitestReport(path, cwd = process.cwd()) {
  try {
    const report = JSON.parse(readFileSync(path, "utf8"));
    if (typeof report?.success !== "boolean" || !Array.isArray(report.testResults) || report.testResults.length === 0) return null;
    const counts = report.testResults.map(file => {
      if (!["passed", "failed", "skipped", "pending"].includes(file.status) || !Array.isArray(file.assertionResults)) return null;
      if (file.assertionResults.some(test => !["passed", "failed", "skipped", "pending"].includes(test.status))) return null;
      const passed = file.assertionResults.filter(test => test.status === "passed").length;
      const failed = file.assertionResults.filter(test => test.status === "failed").length;
      const skipped = file.assertionResults.filter(test => test.status === "skipped" || test.status === "pending").length;
      if (typeof file.name !== "string") return null;
      const name = relative(cwd, file.name).replaceAll("\\", "/");
      if (!name || name === ".." || name.startsWith("../") || isAbsolute(name)) return null;
      const status = failed > 0 || file.status === "failed" ? "failed" :
        passed === 0 ? "skipped" : "passed";
      return { name, passed, failed, skipped, status };
    });
    return counts.every(Boolean) && new Set(counts.map(file => file.name.toLowerCase())).size === counts.length ? {
      testFiles: counts.length,
      reportSuccess: report.success,
      passedFiles: counts.filter(file => file.status === "passed").length,
      skippedFiles: counts.filter(file => file.status === "skipped" || file.status === "pending").length,
      passedTests: counts.reduce((sum, file) => sum + file.passed, 0),
      failedTests: counts.reduce((sum, file) => sum + file.failed, 0),
      skippedTests: counts.reduce((sum, file) => sum + file.skipped, 0),
      passedTestsByFile: Object.fromEntries(counts.filter(file => file.status === "passed").map(file => [file.name, file.passed])),
      passedFileNames: counts.filter(file => file.status === "passed").map(file => file.name),
      skippedFileNames: counts.filter(file => file.status === "skipped" || file.status === "pending").map(file => file.name),
      failedFileNames: counts.filter(file => file.status === "failed" || file.failed > 0).map(file => file.name),
    } : null;
  } catch {
    return null;
  }
}

export function inspectWindowsAccountContext({ spawn = spawnSync, platform = process.platform, systemRoot = process.env.SystemRoot } = {}) {
  if (platform !== "win32") return { status: "unavailable", administratorGroupMember: null };
  const unknown = { status: "unverified", administratorGroupMember: null };
  if (!systemRoot || !isAbsolute(systemRoot)) return unknown;
  const result = spawn(join(systemRoot, "System32", "whoami.exe"), ["/groups", "/fo", "csv", "/nh"], {
    encoding: "utf8", windowsHide: true, timeout: 5000, maxBuffer: 1024 * 1024, shell: false,
  });
  if (result.error || result.status !== 0 || typeof result.stdout !== "string") return unknown;
  // Match the SID column, never localized group names or UAC-filtered attributes.
  const rows = result.stdout.trim().split(/\r?\n/);
  const sids = rows.map(row => /^"(?:[^"]|"")*","(?:[^"]|"")*","(S-1-\d+(?:-\d+)+)","(?:[^"]|"")*"$/.exec(row)?.[1]);
  if (sids.includes(undefined) || !sids.includes("S-1-1-0")) return unknown;
  return { status: "verified", administratorGroupMember: sids.includes("S-1-5-32-544") };
}

export function runFullVitest({ cwd, env, spawn = spawnSync }) {
  const scratchRoot = join(cwd, ".cache", "task-scratch");
  mkdirSync(scratchRoot, { recursive: true });
  const scratch = mkdtempSync(join(scratchRoot, "windows-scope-comparison-"));
  writeFileSync(join(scratch, "owner.json"), `${JSON.stringify({
    task: "#1065 Windows scope comparison",
    purpose: "temporary full Vitest JSON report",
    createdAt: new Date().toISOString(),
    ownerPid: process.pid,
  }, null, 2)}\n`, { flag: "wx" });
  const reportPath = join(scratch, "vitest.json");
  const started = performance.now();
  try {
    const childEnv = { ...env };
    for (const key of ["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE", "GITHUB_STEP_SUMMARY"]) delete childEnv[key];
    const child = spawn(process.execPath, ["./node_modules/vitest/vitest.mjs", "run", "--reporter=default", "--reporter=json", `--outputFile.json=${reportPath}`], {
      cwd, env: childEnv, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024, shell: false,
    });
    const counts = parseVitestReport(reportPath, cwd);
    return {
      status: child.status === 0 && counts?.reportSuccess === true && counts.passedTests > 0 &&
        counts.failedTests === 0 && counts.failedFileNames.length === 0 ? "passed" : "failed",
      exitCode: child.status,
      reason: child.error?.code === "ENOENT" ? "command-unavailable" :
        counts?.reportSuccess === false ? "vitest-reported-failure" :
          counts?.failedTests > 0 || counts?.failedFileNames.length > 0 ? "tests-failed" :
            counts?.passedTests === 0 ? "no-passing-tests" : counts ? "tests-passed" : "incomplete-test-result",
      ...(counts ?? {}),
      elapsedMs: Math.round(performance.now() - started),
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

export async function compareWindowsReleaseTestScopes(
  { repository, targetTag, candidateCommit, candidateVersion, cwd = process.cwd(), releaseWorkflow = false },
  { observe = observeWindowsReleaseTests, executeTargeted = runWindowsReleaseTests, executeFull = runFullVitest,
    inspectAccount = inspectWindowsAccountContext, env = process.env, platform = process.platform, arch = process.arch } = {},
) {
  const actualPlatform = platform === "win32" ? `windows-${arch}` : `${platform}-${arch}`;
  const receipt = {
    schemaVersion: 1,
    kind: "windows-release-test-scope-comparison",
    platform: actualPlatform,
    candidateCommit: exactSha(candidateCommit) ? candidateCommit : null,
    accountContext: null,
    observation: null,
    planSha256: null,
    targetedRuns: [],
    fullRun: null,
    comparison: null,
  };
  const finish = (status, reason) => ({ ...receipt, status, reason });

  if (actualPlatform !== "windows-x64") return finish("failed", "target-platform-unavailable");
  try {
    receipt.accountContext = inspectAccount({ platform });
  } catch {
    receipt.accountContext = { status: "unverified", administratorGroupMember: null };
  }
  if (receipt.accountContext?.status !== "verified" || typeof receipt.accountContext.administratorGroupMember !== "boolean") {
    return finish("failed", "account-context-unverified");
  }
  if (!receipt.candidateCommit || !checkoutIsClean(cwd, receipt.candidateCommit)) return finish("failed", "candidate-checkout-not-clean-or-mismatched");
  let observation;
  try {
    observation = await observe({ repository, targetTag, candidateCommit, candidateVersion });
  } catch {
    return finish("failed", "trusted-plan-observation-error");
  }
  receipt.observation = observation;
  const { baseline, plan } = observation;
  if (!baseline?.commit || !plan || plan.candidateCommit !== receipt.candidateCommit) return finish("failed", "trusted-plan-unavailable");
  if (plan.mode !== "targeted" || plan.tests.length !== 1 || !targetableTests.has(plan.tests[0])) {
    return finish("failed", "comparison-requires-fixed-mail-or-notes-frontend-plan");
  }
  receipt.planSha256 = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
  const testEnv = { ...env };
  for (const key of ["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE", "GITHUB_STEP_SUMMARY"]) delete testEnv[key];
  const input = { baseline: baseline.commit, candidate: receipt.candidateCommit, expectedPlatform: actualPlatform, plan, cwd, releaseWorkflow };
  const targeted = () => executeTargeted(input, { env: testEnv, platform, arch, log: () => {} });
  let first;
  try {
    first = targeted();
  } catch {
    receipt.targetedRuns.push({ status: "failed", reason: "targeted-execution-error", passedTests: 0, elapsedMs: null });
    return finish("failed", "targeted-execution-error");
  }
  receipt.targetedRuns.push({ status: first.status, reason: first.reason, passedTests: first.results?.[0]?.passedTests ?? 0,
    passedTestsByFile: first.results?.[0]?.passedTestsByFile, elapsedMs: first.elapsedMs });
  try {
    receipt.fullRun = executeFull({ cwd, env: testEnv });
  } catch {
    receipt.fullRun = { status: "failed", reason: "full-execution-error", elapsedMs: null };
    return finish("failed", "full-execution-error");
  }
  let last;
  try {
    last = targeted();
  } catch {
    receipt.targetedRuns.push({ status: "failed", reason: "targeted-execution-error", passedTests: 0, elapsedMs: null });
    return finish("failed", "targeted-execution-error");
  }
  receipt.targetedRuns.push({ status: last.status, reason: last.reason, passedTests: last.results?.[0]?.passedTests ?? 0,
    passedTestsByFile: last.results?.[0]?.passedTestsByFile, elapsedMs: last.elapsedMs });
  if (!checkoutIsClean(cwd, receipt.candidateCommit)) return finish("failed", "candidate-checkout-changed-during-comparison");
  const stablePlan = first.planSha256 === receipt.planSha256 && last.planSha256 === receipt.planSha256;
  const stableCounts = first.results?.[0]?.passedTests > 0 && first.results[0].passedTests === last.results?.[0]?.passedTests;
  const targetedFiles = targetableTests.get(plan.tests[0]);
  const passedFiles = new Set(receipt.fullRun.passedFileNames ?? []);
  const missingTargetedFiles = targetedFiles.filter(file => !passedFiles.has(file));
  // Unrelated suites must not mask missing assertions in the selected module.
  const runs = { targetedFirst: receipt.targetedRuns[0], full: receipt.fullRun, targetedLast: receipt.targetedRuns[1] };
  const missingOrInvalidCounts = Object.fromEntries(Object.entries(runs).map(([name, run]) => [
    name, targetedFiles.filter(file => {
      const count = run.passedTestsByFile?.[file];
      return !Number.isSafeInteger(count) || count <= 0;
    }),
  ]));
  const incompleteFiles = new Set(Object.values(missingOrInvalidCounts).flat());
  const selectedCounts = targetedFiles.map(file => receipt.fullRun.passedTestsByFile?.[file]);
  const fullSelectedPassedTests = missingTargetedFiles.length === 0 && missingOrInvalidCounts.full.length === 0
    ? selectedCounts.reduce((sum, count) => sum + count, 0) : null;
  const mismatchedFiles = targetedFiles.filter(file => !incompleteFiles.has(file) && receipt.targetedRuns.some(run =>
    run.passedTestsByFile[file] !== receipt.fullRun.passedTestsByFile[file]));
  const fullEvidence = incompleteFiles.size === 0 && mismatchedFiles.length === 0 && fullSelectedPassedTests !== null && fullSelectedPassedTests === first.results?.[0]?.passedTests &&
    receipt.fullRun.passedTests >= fullSelectedPassedTests &&
    receipt.fullRun.status === "passed" && receipt.fullRun.reportSuccess === true &&
    receipt.fullRun.testFiles > 0 && receipt.fullRun.passedTests > 0 && receipt.fullRun.failedFileNames?.length === 0;
  const passed = stablePlan && stableCounts && first.status === "passed" && last.status === "passed" && fullEvidence;
  receipt.comparison = {
    targetedMedianMs: Math.round((receipt.targetedRuns[0].elapsedMs + receipt.targetedRuns[1].elapsedMs) / 2),
    targetedPassedTests: stableCounts ? first.results[0].passedTests : null,
    fullSelectedPassedTests,
    fullPassedTests: receipt.fullRun.passedTests ?? null,
    targetedTestIds: plan.tests,
    targetedTestFiles: targetedFiles,
    missingTargetedFiles,
    missingOrInvalidCounts,
    mismatchedFiles,
    fullTestFiles: receipt.fullRun.testFiles ?? null,
    fullPassedFiles: receipt.fullRun.passedFiles ?? null,
    fullSkippedFiles: receipt.fullRun.skippedFiles ?? null,
    fullSkippedTests: receipt.fullRun.skippedTests ?? null,
    fullPassedFileNames: receipt.fullRun.passedFileNames ?? [],
    fullSkippedFileNames: receipt.fullRun.skippedFileNames ?? [],
    fullFailedTests: receipt.fullRun.failedTests ?? null,
    fullFailedFileNames: receipt.fullRun.failedFileNames ?? [],
    sameCandidate: true,
    samePlan: stablePlan,
  };
  if (incompleteFiles.size && Object.values(runs).every(run => run.status === "passed")) {
    return finish("failed", "scope-comparison-file-counts-missing-or-invalid");
  }
  if (!passed) return finish("failed", "scope-comparison-evidence-incomplete");
  // Hosted Windows runners can still provide timings, never standard-account evidence.
  if (receipt.accountContext.administratorGroupMember) return finish("diagnostic", "administrator-account-context");
  return finish("passed", "scope-comparison-complete");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { receipt: { type: "string" } } });
  if (!values.receipt || !isReceiptOutsideCheckout(values.receipt, process.cwd())) {
    throw new Error("--receipt requires a new absolute path outside the checkout");
  }
  const receipt = await compareWindowsReleaseTestScopes({
    repository: process.env.GITHUB_REPOSITORY,
    targetTag: process.env.RELEASE_TAG,
    candidateCommit: process.env.RELEASE_SHA,
    candidateVersion: process.env.APP_VERSION,
    releaseWorkflow: true,
  });
  writeFileSync(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
  console.log(`Windows release scope comparison: ${receipt.status} (${receipt.reason})`);
  if (receipt.status !== "passed" && receipt.status !== "diagnostic") process.exitCode = 1;
}

export function isReceiptOutsideCheckout(value, cwd) {
  if (typeof value !== "string" || !isAbsolute(value)) return false;
  try {
    const destination = resolve(value);
    if (lstatSync(destination, { throwIfNoEntry: false })) return false;
    const root = realpathSync(cwd);
    const parent = realpathSync(dirname(destination));
    const realDestination = join(parent, basename(destination));
    const fromRoot = relative(root, realDestination);
    return fromRoot !== "" && (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot));
  } catch {
    return false;
  }
}
