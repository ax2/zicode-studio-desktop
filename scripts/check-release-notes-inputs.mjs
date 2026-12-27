import { appendFileSync, lstatSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { assertReleaseIssueScope, parseKey, validIssueKey } from "./release-issue-policy.mjs";
import { assertBaseNotes } from "./render-release-issues.mjs";

export function assertReleaseNotesInputs(tag, notes, plan, { platform, publish = false } = {}) {
  assertBaseNotes(notes);
  if (!Array.isArray(plan.milestones) || !plan.milestones.includes(tag))
    throw Error(`Release issue snapshot does not include ${tag}`);

  for (const field of ["extraCompleted", "known"]) {
    if (!Array.isArray(plan[field]) || !plan[field].every(validIssueKey))
      throw Error(`Invalid issue numbers in ${field}`);
  }
  for (const [field, entries] of [["exclude", plan.exclude], ["knownNotes", plan.knownNotes ?? {}]]) {
    if (!entries || typeof entries !== "object" || Array.isArray(entries))
      throw Error(`Invalid issue mapping in ${field}`);
    for (const [number, text] of Object.entries(entries)) {
      if (!validIssueKey(parseKey(number)) || typeof text !== "string" || !text.trim())
        throw Error(`Invalid issue entry in ${field}: ${number}`);
    }
  }

  assertReleaseIssueScope(tag, plan);
  if (!["windows", "all"].includes(platform)) return;
  const version = tag.slice(1).split("-")[0];
  const compare = (left, right) => left.localeCompare(right, "en", { numeric: true });
  const baseline = plan.windowsUpgradeFrom;
  if (baseline === undefined) {
    if (publish && compare(version, "0.7.8") >= 0 && compare(version, "0.8.1") < 0)
      throw Error(`Windows upgrade baseline is required for ${tag}`);
  } else {
    if (typeof baseline?.version !== "string" || !/^\d+\.\d+\.\d+$/.test(baseline.version)
        || compare(baseline.version, version) >= 0 || typeof baseline.sha256 !== "string"
        || !/^[a-f0-9]{64}$/.test(baseline.sha256))
      throw Error(`Invalid Windows upgrade baseline for ${tag}`);
  }
  return baseline;
}

function main([tag, platform, publish]) {
  if (!/^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(tag)) throw Error("Invalid release tag");
  function required(suffix) {
    const name = `docs/releases/${tag}.${suffix}`;
    if (!lstatSync(name, { throwIfNoEntry: false })?.isFile())
      throw Error(`Missing release input: ${name}`);
    const content = readFileSync(name, "utf8");
    if (!content.trim()) throw Error(`Empty release input: ${name}`);
    return content;
  }
  const baseline = assertReleaseNotesInputs(tag, required("md"), JSON.parse(required("issues.json")), {
    platform, publish: publish === "true",
  });
  if (!["windows", "all"].includes(platform)) return;
  if (baseline && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT,
      `windows_baseline_version=${baseline.version}\nwindows_baseline_sha256=${baseline.sha256}\n`);
  }
  for (const file of ["scripts/export-windows-candidate.ps1", "src-tauri/tauri.shell.windows.conf.json"]) {
    const stat = lstatSync(file, {throwIfNoEntry: false});
    if (!stat?.isFile() || stat.size === 0) throw Error(`Missing Windows candidate input: ${file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
