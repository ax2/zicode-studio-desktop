import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The template is based on the CLI's internal template; upgrading the CLI
// requires reapplying and validating the safety changes against the new source.
const expectedCli = "2.11.2";
const expectedTemplateSha256 = "7a449782ba3c5198c8fb0d494a32d56e06ea9ab3f9bf2d3e03c3b4c383b8885d";
const expectedHooksSha256 = "83211c46bed5aa15f52d1f81ecd2740c59e6a060cc31f75e95a9abb8dd176f50";
const lock = readFileSync("bun.lock", "utf8");
const match = lock.match(/"@tauri-apps\/cli":\s*\["@tauri-apps\/cli@([^\"]+)"/);
if (match?.[1] !== expectedCli) {
  throw new Error(`Review Windows installer safety before changing Tauri CLI ${expectedCli} (found ${match?.[1] ?? "none"})`);
}
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
if (config.bundle?.windows?.nsis?.template !== "./windows/installer-safe.nsi") {
  throw new Error("The process-safe Windows installer template must remain enabled");
}
if (config.bundle.windows.nsis.installerHooks !== "./windows/hooks.nsh") {
  throw new Error("The Windows installer safety hooks must remain enabled");
}
for (const [file, expected] of [["installer-safe.nsi", expectedTemplateSha256], ["hooks.nsh", expectedHooksSha256]]) {
  const text = readFileSync("src-tauri/windows/" + file, "utf8").replaceAll("\r\n", "\n");
  if (createHash("sha256").update(text).digest("hex") !== expected) {
    throw new Error("Review Windows installer safety and update the pinned checksum for " + file);
  }
}
console.log(`Windows installer template pinned to Tauri CLI ${expectedCli}`);
