import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The template is based on the CLI's internal template; upgrading the CLI
// requires reapplying and validating the safety changes against the new source.
const expectedCli = "2.11.2";
const expectedTemplateSha256 = "9089fba130f91b55295cf31734a6baec8ae8ffa2cd7d6e835813c0f874df6928";
const expectedHooksSha256 = "43bbd48ebe5e4ec7fdebef85945751a1944a696844fa937ece11134b76c676c5";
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
