import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { hasWindowsReleaseTestCommand, runWindowsReleaseTestCommand } from "./windows-release-test-commands.mjs";
import { planWindowsReleaseTests } from "./windows-release-test-plan.mjs";

const supportedPlatform = "windows-x64";
const sha = /^(?!0{40}$)[0-9a-f]{40}$/;
const exactSha = value => typeof value === "string" && sha.test(value);

function git(cwd, args) {
  const result = spawnSync("git", [
    "--no-replace-objects", "--no-lazy-fetch", "-c", "core.fsmonitor=false", ...args,
  ], { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout.trimEnd() : null;
}

function checkoutProblem(cwd, candidateCommit, releaseWorkflow) {
  if (git(cwd, ["rev-parse", "--show-prefix"]) !== "" ||
      git(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]) !== candidateCommit) {
    return "candidate-head-mismatch";
  }
  const tracked = git(cwd, ["ls-files", "-v", "-z"]);
  // The release job deliberately omits this developer mirror and uses crates.io.
  const hidden = tracked?.split("\0").filter(entry => /^[a-zS] /.test(entry));
  const cleanIndex = releaseWorkflow
    ? hidden?.length === 1 && hidden[0] === "S .cargo/config.toml" &&
      !lstatSync(join(cwd, ".cargo/config.toml"), { throwIfNoEntry: false })
    : hidden?.length === 0;
  if (!cleanIndex ||
      git(cwd, ["status", "--porcelain=v1", "--untracked-files=normal", "--ignore-submodules=none"]) !== "") {
    return "candidate-worktree-not-clean";
  }
  return null;
}

// Baseline and candidate are separate trusted inputs; the plan file is only a proposal.
export function runWindowsReleaseTests(
  { baseline, candidate, expectedPlatform, plan, cwd = process.cwd(), releaseWorkflow = false },
  { spawn, env = process.env, platform = process.platform, arch = process.arch,
    log = text => process.stderr.write(text), preflight = () => null } = {},
) {
  const started = performance.now();
  const actualPlatform = platform === "win32" ? `windows-${arch}` : `${platform}-${arch}`;
  const receipt = {
    schemaVersion: 1,
    baselineCommit: exactSha(baseline) ? baseline : null,
    candidateCommit: exactSha(candidate) ? candidate : null,
    expectedPlatform: expectedPlatform === supportedPlatform ? expectedPlatform : null,
    actualPlatform,
    plan: null,
    planSha256: null,
    rustTestThreads: null,
    results: [],
  };
  const finish = (reason, passed = false) => ({
    ...receipt,
    status: passed ? "passed" : "failed",
    recommendedMode: passed ? "targeted" : "full",
    reason,
    elapsedMs: Math.round(performance.now() - started),
  });

  if (!receipt.expectedPlatform || receipt.expectedPlatform !== actualPlatform) return finish("target-platform-unavailable");
  if (!receipt.candidateCommit) return finish("invalid-candidate");
  const initialProblem = checkoutProblem(cwd, candidate, releaseWorkflow);
  if (initialProblem) return finish(initialProblem);
  if (!plan) return finish("invalid-plan");

  const verified = planWindowsReleaseTests({
    baseline: receipt.baselineCommit,
    candidate,
    cwd,
    forceFull: Array.isArray(plan.reasons) && plan.reasons.some(reason => reason?.code === "forced-full"),
  });
  if (!isDeepStrictEqual(plan, verified)) return finish("plan-mismatch");
  receipt.plan = verified;
  receipt.planSha256 = createHash("sha256").update(JSON.stringify(verified)).digest("hex");
  if (verified.mode !== "targeted") return finish("full-plan-required");
  if (!verified.tests.length || !verified.tests.every(hasWindowsReleaseTestCommand)) return finish("incomplete-test-mapping");
  const unavailable = preflight(env);
  if (unavailable) return finish(unavailable);

  receipt.rustTestThreads = env.RUST_TEST_THREADS || "2";
  const testEnv = { ...env, RUST_TEST_THREADS: receipt.rustTestThreads };
  let problem = checkoutProblem(cwd, candidate, releaseWorkflow);
  for (const id of verified.tests) {
    if (problem) {
      receipt.results.push({
        id, status: "not-run", reason: problem, exitCode: null, signal: null, passedTests: 0, elapsedMs: 0,
      });
      continue;
    }
    receipt.results.push(runWindowsReleaseTestCommand(id, { cwd, env: testEnv, spawn, log }));
    problem = checkoutProblem(cwd, candidate, releaseWorkflow);
  }
  if (problem) return finish(problem);
  if (receipt.results.some(result => result.status !== "passed")) return finish("targeted-tests-not-passed");
  return finish("targeted-tests-passed", true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let values;
  try {
    ({ values } = parseArgs({
      options: {
        baseline: { type: "string" },
        candidate: { type: "string" },
        platform: { type: "string" },
        plan: { type: "string" },
      },
    }));
  } catch {
    console.error("Usage: node scripts/run-windows-release-tests.mjs --baseline SHA --candidate SHA --platform windows-x64 --plan PATH");
  }
  let plan;
  try {
    if (values?.plan) plan = JSON.parse(readFileSync(values.plan, "utf8"));
  } catch {
    // Missing and malformed plan files both produce an invalid-plan receipt.
  }
  const receipt = runWindowsReleaseTests({
    baseline: values?.baseline, candidate: values?.candidate, expectedPlatform: values?.platform, plan,
  });
  console.log(JSON.stringify(receipt, null, 2));
  process.exitCode = receipt.status === "passed" ? 0 : 1;
}
