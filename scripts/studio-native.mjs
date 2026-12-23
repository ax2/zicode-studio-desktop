import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { appNames, sourceApp } from "./studio-app.mjs";

const tests = {
  browser: ["browser_store::history::", "browser_store::bookmarks::"],
  blog: ["blog_workspace::"],
  notes: ["notes_vault::"],
  mail: ["mail_local::"],
  "visual-assets": ["visual_assets::catalog::", "visual_assets::tags::", "visual_assets::name_search::",
    "visual_assets::collections::", "visual_assets::duplicates::", "visual_assets::semantic_search::"],
};
function check(manifest, filters, args = []) {
  const result = execFileSync("cargo", ["test", "--locked", "--manifest-path", manifest, ...args, "--", ...filters],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 16 * 1024 * 1024 });
  console.log(result);
  if (!result.split("\n").some(line => line.startsWith("test ") && line.trim().endsWith(" ... ok")))
    throw Error("No tests executed: " + filters);
}
if (process.argv[2] === "test") {
  for (const name of process.env.APPS.split(",")) {
    if (!Object.hasOwn(tests, name)) throw Error("Unknown native application");
    check("src-tauri/Cargo.toml", tests[name], ["--bin", "zicode-studio-desktop"]);
    if (name === "mail") check("src-tauri/mail-alibaba/Cargo.toml", ["directory_preferences::"]);
  }
} else {
  const changed = appNames.filter(name => {
    const app = sourceApp(name);
    // UI-only apps have no native files or Rust test filters.
    if (![...app.fixed.keys()].some(key => key.startsWith("native/"))) return false;
    const previous = app.pins(execFileSync("git", ["show", process.env.BASE + ":" + app.lock], { encoding: "utf8" }));
    if (previous.sha256 === app.pins().sha256) return false;
    const old = app.downloadPinned(previous);
    const current = app.verify();
    return [...app.fixed.keys()].some(key => key.startsWith("native/") && current.files[key] !== old.files[key]);
  });
  appendFileSync(process.env.GITHUB_OUTPUT, "changed=" + changed.join(",") + "\n");
}
