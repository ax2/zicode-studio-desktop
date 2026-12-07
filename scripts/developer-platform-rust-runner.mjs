import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { CHECKS, runStep } from "./developer-platform-checks.mjs";
import { bindWindowsCargoRunner, planWindowsTestReuse } from "./developer-platform-rust-plan.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export function sha256File(path) {
  const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(1024 * 1024), fd = openSync(path, "r");
  try {
    while (true) {
      const count = readSync(fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      hash.update(buffer.subarray(0, count));
    }
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

export function executeRunner({ argv, env, cwd, platform, checks = CHECKS, run = runStep, read = readFileSync, exists = existsSync, hash = sha256File }) {
  if (platform !== "win32" || env.ZICODE_CI_EXPECTED_RUST_TARGET !== "x86_64-pc-windows-msvc") throw new Error("unsupported_windows_test_target");
  const target = env.CARGO_TARGET_DIR;
  if (!target || !win32.isAbsolute(target) || !env.ZICODE_REUSE_OUTPUT || !win32.isAbsolute(env.ZICODE_REUSE_OUTPUT)) throw new Error("invalid_runner_paths");
  const executable = bindWindowsCargoRunner({ argv, expectedExecutable: argv[0] });
  const relative = win32.relative(target, executable);
  if (!relative || relative === ".." || relative.startsWith(`..${win32.sep}`) || win32.isAbsolute(relative) ||
      !/^zicode_studio_desktop-[0-9a-f]+\.exe$/i.test(win32.basename(executable)) || !exists(executable)) throw new Error("invalid_app_test_executable");
  const directory = env.ZICODE_REUSE_OUTPUT;
  const executableSha256 = hash(executable);
  if (!/^[a-f0-9]{64}$/.test(executableSha256)) throw new Error("invalid_executable_sha256");
  const plan = planWindowsTestReuse(checks, executable);
  const results = [];
  for (const step of plan) {
    const wrapped = { ...step, environment: () => step.environment?.({ cwd: ROOT, directory, env }) ?? {} };
    const result = run(wrapped, { cwd, directory, env });
    if (result.status === "passed") {
      const output = String(read(join(directory, result.log), "utf8")).replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g"), "");
      if (!/test result: ok\. 1 passed; 0 failed; 0 ignored;/.test(output)) {
        result.status = "failed";
        result.errorCode = "exact_test_not_executed";
      }
    }
    results.push(result);
  }
  if (hash(executable) !== executableSha256) throw new Error("test_executable_changed");
  return { schemaVersion: 1, executable, executableSha256, results, passed: results.length === 11 && results.every(result => result.status === "passed") };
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
