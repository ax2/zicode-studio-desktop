import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { blogFrontendTestFiles, mailFrontendTestFiles, notesFrontendTestFiles } from "./windows-release-test-plan.mjs";

const astroTest = "blog_workspace::astro_build::tests::real_verified_windows_astro_build_and_local_publication";
const cargoArgs = [
  "test", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--bin", "zicode-studio-desktop",
  "--target", "x86_64-pc-windows-msvc", "--color", "never",
];

function frontendCount(cwd, reportPath, files) {
  let report;
  try {
    report = JSON.parse(readFileSync(reportPath, "utf8"));
  } catch {
    return 0;
  }
  if (report?.success !== true || !Array.isArray(report.testResults) ||
      report.testResults.length !== files.length) return 0;
  if (report.testResults.some(file => typeof file?.name !== "string" || !Array.isArray(file.assertionResults))) return 0;
  const passedByFile = new Map(report.testResults.map(file => [
    resolve(cwd, file.name).toLowerCase(),
    file.status === "passed" ? file.assertionResults.filter(test => test?.status === "passed").length : 0,
  ]));
  const counts = files.map(file => passedByFile.get(resolve(cwd, file).toLowerCase()));
  return counts.every(count => count > 0) ? counts.reduce((total, count) => total + count, 0) : 0;
}

function rustCount(stdout, exact) {
  const summaries = [...stdout.matchAll(/^test result: ok\. (\d+) passed; 0 failed; \d+ ignored;/gm)];
  if (summaries.length !== 1) return 0;
  const count = Number(summaries[0][1]);
  if (exact && (count !== 1 || !stdout.split(/\r?\n/).includes(`test ${exact} ... ok`))) return 0;
  return count;
}

function frontendCommand(files) {
  return {
    executable: process.execPath,
    args: reportPath => [
      "./node_modules/vitest/vitest.mjs", "run", ...files,
      "--reporter=default", "--reporter=json", `--outputFile.json=${reportPath}`,
    ],
    count: (cwd, reportPath) => frontendCount(cwd, reportPath, files),
    report: true,
  };
}

const commands = new Map([
  ["blog.frontend", frontendCommand(blogFrontendTestFiles)],
  ["mail.frontend", frontendCommand(mailFrontendTestFiles)],
  ["notes.frontend", frontendCommand(notesFrontendTestFiles)],
  ["blog.rust", {
    executable: "cargo",
    args: () => [...cargoArgs, "blog_workspace::", "--", "--format", "pretty"],
    count: (_cwd, _reportPath, stdout) => rustCount(stdout),
  }],
  ["blog.windows-astro-publication", {
    executable: "cargo",
    args: () => [...cargoArgs, astroTest, "--", "--ignored", "--exact", "--format", "pretty"],
    count: (_cwd, _reportPath, stdout) => rustCount(stdout, astroTest),
    requiredEnv: "ZICODE_BLOG_OWNED_ASTRO_TOOLCHAIN",
  }],
]);

export function hasWindowsReleaseTestCommand(id) {
  return commands.has(id);
}

export function runWindowsReleaseTestCommand(id, { cwd, env, spawn = spawnSync, log }) {
  const started = performance.now();
  const result = (status, reason, exitCode = null, signal = null, passedTests = 0) => ({
    id, status, reason, exitCode, signal, passedTests, elapsedMs: Math.round(performance.now() - started),
  });
  const command = commands.get(id);
  if (!command) return result("not-run", "unmapped-test");
  if (command.requiredEnv && !env[command.requiredEnv]?.trim()) return result("not-run", "astro-toolchain-unavailable");

  let scratch;
  try {
    if (command.report) {
      const root = join(cwd, ".cache", "task-scratch");
      mkdirSync(root, { recursive: true });
      scratch = mkdtempSync(join(root, "windows-release-test-"));
    }
    const reportPath = scratch && join(scratch, "vitest.json");
    const child = spawn(command.executable, command.args(reportPath), {
      cwd, env, encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024, shell: false,
    });
    log(child.stdout ?? "");
    log(child.stderr ?? "");
    if (child.error) {
      return result("failed", child.error.code === "ENOENT" ? "command-unavailable" : "command-error");
    }
    if (child.status !== 0) return result("failed", "command-failed", child.status, child.signal);
    const passedTests = command.count(cwd, reportPath, child.stdout ?? "");
    return passedTests > 0
      ? result("passed", "tests-passed", 0, null, passedTests)
      : result("failed", "incomplete-test-result", 0);
  } catch {
    return result("failed", "test-execution-or-report-error");
  } finally {
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        log(`Could not remove temporary test report directory: ${scratch}\n`);
      }
    }
  }
}
