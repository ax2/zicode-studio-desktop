import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { CHECKS, runStep } from "./developer-platform-checks.mjs";
import { bindWindowsCargoRunner, planWindowsTestReuse } from "./developer-platform-rust-plan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function executeRunner({ argv, env, cwd, platform, checks = CHECKS, run = runStep, read = readFileSync, exists = existsSync }) {
  if (platform !== "win32" || env.ZICODE_CI_EXPECTED_RUST_TARGET !== "x86_64-pc-windows-msvc") throw new Error("unsupported_windows_test_target");
  const target = env.CARGO_TARGET_DIR;
  if (!target || !win32.isAbsolute(target) || !env.ZICODE_REUSE_OUTPUT || !win32.isAbsolute(env.ZICODE_REUSE_OUTPUT)) throw new Error("invalid_runner_paths");
  const executable = bindWindowsCargoRunner({ argv, expectedExecutable: argv[0] });
  const relative = win32.relative(target, executable);
  if (!relative || relative === ".." || relative.startsWith(`..${win32.sep}`) || win32.isAbsolute(relative) ||
      !/^zicode_studio_desktop-[0-9a-f]+\.exe$/i.test(win32.basename(executable)) || !exists(executable)) throw new Error("invalid_app_test_executable");
  const directory = env.ZICODE_REUSE_OUTPUT;
  const plan = planWindowsTestReuse(checks, executable);
  const results = [];
  for (const step of plan) {
    const wrapped = { ...step, environment: () => step.environment?.({ cwd: ROOT, directory, env }) ?? {} };
    const result = run(wrapped, { cwd, directory, env });
    if (result.status === "passed") {
      const output = String(read(join(directory, result.log), "utf8")).replace(/\x1b\[[0-9;]*m/g, "");
      if (!/test result: ok\. 1 passed; 0 failed; 0 ignored;/.test(output)) {
        result.status = "failed";
        result.errorCode = "exact_test_not_executed";
      }
    }
    results.push(result);
  }
  return { schemaVersion: 1, executable, results, passed: results.length === 11 && results.every(result => result.status === "passed") };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = executeRunner({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), platform: process.platform });
    writeFileSync(join(process.env.ZICODE_REUSE_OUTPUT, "rust-reuse-results.json"), JSON.stringify(report));
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    console.error(`Rust reuse runner failed: ${error.message}`);
    process.exitCode = 1;
  }
}
