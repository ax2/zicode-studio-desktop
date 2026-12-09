import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { exactSha, releaseRepository, resolveWindowsReleaseBaseline, stableTag } from "./windows-release-baseline.mjs";
import { planWindowsReleaseTests } from "./windows-release-test-plan.mjs";

function git(cwd, args, timeout = 30000) {
  const result = spawnSync("git", ["--no-replace-objects", "--no-lazy-fetch", ...args], {
    cwd,
    encoding: "utf8",
    timeout,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return result.status === 0 ? result.stdout.trim() : null;
}

function sourceVersion(cwd, sha) {
  try {
    return JSON.parse(git(cwd, ["show", `${sha}:src-tauri/tauri.conf.json`]))?.version;
  } catch {
    return null;
  }
}

export async function observeWindowsReleaseTests(
  { repository, targetTag, candidateCommit, candidateVersion, cwd = process.cwd() },
  { resolveBaseline = resolveWindowsReleaseBaseline, runGit = git } = {},
) {
  const started = performance.now();
  const report = {
    schemaVersion: 1,
    effectiveGate: "full",
    targetTag: stableTag(targetTag) ? targetTag : null,
    candidateCommit: exactSha(candidateCommit) ? candidateCommit : null,
    baselineTag: null,
    baseline: null,
    plan: null,
  };
  const finish = reason => ({
    ...report,
    proposedMode: report.plan?.mode ?? "full",
    reason,
    elapsedMs: Math.round(performance.now() - started),
  });
  try {
    if (repository !== releaseRepository) return finish("unexpected-release-repository");
    if (!report.targetTag) return finish("unsupported-target-version");
    if (!report.candidateCommit || runGit(cwd, ["rev-parse", "--verify", "HEAD"]) !== candidateCommit ||
        `v${candidateVersion}` !== targetTag || sourceVersion(cwd, candidateCommit) !== candidateVersion) {
      return finish("candidate-source-mismatch");
    }

    const resolution = await resolveBaseline(targetTag);
    report.baselineTag = resolution.baseline?.tag ?? resolution.tag ?? null;
    if (!resolution.baseline) return finish(resolution.reason);
    report.baseline = resolution.baseline;
    const { ref, refSha, commit, tag } = report.baseline;
    // Fetch only the named ref from the canonical public origin, without creating local
    // tags or changing the checkout used for the frozen candidate.
    const fetched = runGit(cwd, [
      "fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", "--no-auto-maintenance",
      `https://github.com/${releaseRepository}.git`, ref,
    ]);
    if (fetched === null) return finish("baseline-ref-fetch-failed");
    if (runGit(cwd, ["rev-parse", "--verify", "FETCH_HEAD"]) !== refSha ||
        runGit(cwd, ["rev-parse", "--verify", "FETCH_HEAD^{commit}"]) !== commit ||
        sourceVersion(cwd, commit) !== tag.slice(1)) {
      return finish("baseline-source-mismatch");
    }
    if (runGit(cwd, ["rev-parse", "--verify", "HEAD"]) !== candidateCommit)
      return finish("candidate-source-mismatch");
    report.plan = planWindowsReleaseTests({ baseline: commit, candidate: candidateCommit, cwd });
    return finish("plan-recorded");
  } catch {
    return finish("observation-error");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = await observeWindowsReleaseTests({
    repository: process.env.GITHUB_REPOSITORY,
    targetTag: process.env.RELEASE_TAG,
    candidateCommit: process.env.RELEASE_SHA,
    candidateVersion: process.env.APP_VERSION,
  });
  console.log(JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { plan, ...outcome } = report;
    const summary = plan ? { ...outcome, plan: {
      modules: plan.modules,
      tests: plan.tests,
      changedPathCount: plan.changes?.length ?? null,
      reasonCount: plan.reasons.length,
      reasons: plan.reasons.slice(0, 20),
    } } : report;
    const safe = JSON.stringify(summary, null, 2).replaceAll("<", "\\u003c").replaceAll("`", "\\u0060");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Windows release test scope (observation only)\n\n\`\`\`json\n${safe}\n\`\`\`\n`);
  }
}
