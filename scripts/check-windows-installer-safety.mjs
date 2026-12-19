import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// The template is based on the CLI's internal template; upgrading the CLI
// requires reapplying and validating the safety changes against the new source.
const expectedCli = "2.11.2";
const expectedTemplateSha256 = "9a7b968f74ec0c2373b2bf97e2221cd9882dc311b5fd4c24d6f163eea40c9c38";
const lock = readFileSync("bun.lock", "utf8");
const match = lock.match(/"@tauri-apps\/cli":\s*\["@tauri-apps\/cli@([^\"]+)"/);
if (match?.[1] !== expectedCli) {
  throw new Error(`Review Windows installer safety before changing Tauri CLI ${expectedCli} (found ${match?.[1] ?? "none"})`);
}
const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
if (config.bundle?.windows?.nsis?.template !== "./windows/installer-safe.nsi") {
  throw new Error("The process-safe Windows installer template must remain enabled");
}
const template = readFileSync("src-tauri/windows/installer-safe.nsi", "utf8").replaceAll("\r\n", "\n");
const hash = createHash("sha256").update(template).digest("hex");
if (hash !== expectedTemplateSha256) {
  throw new Error("Windows installer template changed: review process safety and update the pinned template checksum");
}
console.log(`Windows installer template pinned to Tauri CLI ${expectedCli}`);
