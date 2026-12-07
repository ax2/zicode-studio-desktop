import { win32 } from "node:path";

// Planning only: direct libtest execution must not replace Cargo until its
// Windows runtime environment and evidence have been verified against Cargo.
export const REUSABLE_TEST_IDS = Object.freeze([
  "resource-worker-http", "devtools-image-020-host-worker", "embedded-pi-host-plugin",
  "devtools-inspect-pi-worker", "devtools-inspect-012-host-worker", "devtools-inspect-012-pi-worker",
  "devtools-text-041-pi-worker", "devtools-trace-011-pi-worker", "devtools-transforms-011-pi-worker",
  "devtools-json-host-worker", "devtools-json-pi-worker",
]);

export function selectWindowsTestExecutable({ stdout, cargoExitCode, targetDirectory, expectedPackageId, platform, rustTarget }) {
  if (platform !== "win32" || rustTarget !== "x86_64-pc-windows-msvc") throw new Error("unsupported_windows_test_target");
  if (cargoExitCode !== 0) throw new Error("test_compilation_failed");
  if (!win32.isAbsolute(targetDirectory) || !expectedPackageId) throw new Error("invalid_artifact_binding");
  const artifacts = [];
  for (const line of stdout.split(/\r?\n/).filter(Boolean)) {
    let item;
    try { item = JSON.parse(line); } catch { throw new Error("invalid_cargo_json"); }
    if (item.reason === "compiler-artifact" && item.package_id === expectedPackageId &&
        item.target?.name === "zicode-studio-desktop" && item.target?.kind?.includes("bin") &&
        item.profile?.test === true && typeof item.executable === "string") artifacts.push(item.executable);
  }
  if (artifacts.length !== 1) throw new Error("expected_one_app_test_executable");
  const executable = artifacts[0];
  const relative = win32.relative(targetDirectory, executable);
  if (!win32.isAbsolute(executable) || !relative || relative === ".." || relative.startsWith(`..${win32.sep}`) ||
      win32.isAbsolute(relative) || !executable.toLowerCase().endsWith(".exe")) throw new Error("invalid_app_test_executable");
  return executable;
}

// The runner receives the runtime environment and cwd from Cargo. Bind its
// executable to the separately inspected test artifact before planning work.
export function bindWindowsCargoRunner({ argv, expectedExecutable }) {
  if (!Array.isArray(argv) || argv.length !== 2 || argv[1] !== "--ignored" ||
      !win32.isAbsolute(expectedExecutable) || !win32.isAbsolute(argv[0]) ||
      win32.normalize(argv[0]).toLowerCase() !== win32.normalize(expectedExecutable).toLowerCase()) {
    throw new Error("unexpected_cargo_runner_invocation");
  }
  return argv[0];
}

export function planWindowsTestReuse(checks, executable) {
  if (!win32.isAbsolute(executable) || !executable.toLowerCase().endsWith(".exe")) throw new Error("invalid_app_test_executable");
  const plans = [], names = new Set();
  for (const id of REUSABLE_TEST_IDS) {
    const matches = checks.filter(step => step.id === id);
    if (matches.length !== 1) throw new Error(`expected_one_step:${id}`);
    const step = matches[0], args = step.args ?? [], split = args.indexOf("--");
    if (step.command !== "cargo" || args.slice(0, 6).join("\0") !==
        ["test", "--manifest-path", "src-tauri/Cargo.toml", "--locked", "--bin", "zicode-studio-desktop"].join("\0") ||
        split !== 7 || !args[6] || !args.slice(split + 1).includes("--ignored") ||
        !args.slice(split + 1).includes("--exact") || names.has(args[6])) throw new Error(`invalid_test_step:${id}`);
    names.add(args[6]);
    plans.push({ ...step, command: executable, args: [args[6], ...args.slice(split + 1)], cargoTestName: args[6] });
  }
  return plans;
}
