import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The template is based on the CLI's internal template; upgrading the CLI
// requires reapplying and validating the safety changes against the new source.
const expectedCli = "2.11.2";
const expectedTemplateSha256 = "aee7ba0fbceb5e0f14035c82a15c94eca9127d3919822ee3845851db870b3b1d";
const expectedHooksSha256 = "fc4f791dc20c167e159743398641a59fff2efb2b689ba999123c08f235c639bb";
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
