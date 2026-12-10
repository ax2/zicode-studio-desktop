import { createHash } from "node:crypto";
import { appendFileSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { observeWindowsReleaseTests } from "./observe-windows-release-tests.mjs";
import { runWindowsReleaseTests } from "./run-windows-release-tests.mjs";
import { exactSha } from "./windows-release-baseline.mjs";

function astroPreflight(env) {
  const root = env.ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN;
  if (!root || !isAbsolute(root)) return "astro-toolchain-unavailable";
  try {
    // The native test verifies the pinned bytes and dependency tree itself.
    const files = ["bun.exe", "bun.lock", "node_modules/astro/astro.js", "node_modules/@esbuild/win32-x64/esbuild.exe"];
    if (files.every(name => statSync(join(root, name), { throwIfNoEntry: false })?.isFile())) return null;
  } catch (error) {
    if (!["EACCES", "EPERM", "ENOTDIR"].includes(error.code)) throw error;
  }
  return "astro-toolchain-unavailable";
}

export async function runWindowsReleaseTestTrial(
  { repository, targetTag, candidateCommit, candidateVersion, releaseWorkflow = false, workflowCommit = null },
  { observe = observeWindowsReleaseTests, execute = runWindowsReleaseTests, env = process.env } = {},
) {
  const started = performance.now();
  const receipt = {
    schemaVersion: 1,
    targetTag,
    candidateCommit,
    candidateVersion,
    workflowCommit,
    platform: "windows-x64",
    observation: null,
    planSha256: null,
    execution: null,
  };
  const finish = (mode, reason) => ({
    ...receipt, mode, reason, elapsedMs: Math.round(performance.now() - started), finishedAtUnixMs: Date.now(),
  });

  try {
    if (releaseWorkflow && !exactSha(workflowCommit)) return finish("failed", "invalid-verification-source");
    const observation = await observe({ repository, targetTag, candidateCommit, candidateVersion });
    receipt.observation = observation;
    const { baseline, plan, reason } = observation;
    if (["candidate-source-mismatch", "unexpected-release-repository"].includes(reason)) {
      return finish("failed", reason);
    }
    if (!plan) return finish("full", reason);
    receipt.planSha256 = createHash("sha256").update(JSON.stringify(plan)).digest("hex");
    if (plan.mode === "full") return finish("full", "full-plan-required");

    // Candidate test processes do not need to write GitHub Actions control files.
    const testEnv = { ...env };
    for (const key of ["GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STATE", "GITHUB_STEP_SUMMARY"]) {
      delete testEnv[key];
    }
    receipt.execution = execute({
      baseline: baseline.commit, candidate: candidateCommit, expectedPlatform: receipt.platform, plan, releaseWorkflow,
    }, {
      env: testEnv,
      preflight: plan.tests.includes("blog.windows-astro-publication") ? astroPreflight : undefined,
    });
    if (receipt.execution.planSha256 === receipt.planSha256) {
      if (receipt.execution.status === "passed") return finish("targeted", receipt.execution.reason);
      if (receipt.execution.reason === "astro-toolchain-unavailable" && receipt.execution.results.length === 0) {
        return finish("full", receipt.execution.reason);
      }
    }
    return finish("failed", receipt.execution.reason);
  } catch (error) {
    console.error(error);
    return finish("failed", "trial-execution-error");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: { receipt: { type: "string" }, "release-workflow": { type: "boolean" } },
  });
  if (!values.receipt || !isAbsolute(values.receipt)) throw new Error("--receipt requires an absolute path outside the checkout");
  const receipt = await runWindowsReleaseTestTrial({
    repository: process.env.GITHUB_REPOSITORY,
    targetTag: process.env.RELEASE_TAG,
    candidateCommit: process.env.RELEASE_SHA,
    candidateVersion: process.env.APP_VERSION,
    releaseWorkflow: values["release-workflow"],
    workflowCommit: process.env.GITHUB_WORKFLOW_SHA ?? null,
  });
  writeFileSync(values.receipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
  console.log(`Windows release test trial: ${receipt.mode} (${receipt.reason}), ${receipt.elapsedMs} ms`);
  if (receipt.mode === "failed") {
    process.exitCode = 1;
  } else if (values["release-workflow"]) {
    appendFileSync(process.env.GITHUB_OUTPUT, `mode=${receipt.mode}\n`);
  } else if (receipt.mode === "full") {
    process.exitCode = 2;
  }
}
