// Only run on trusted main. This process never installs or executes upstream code.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { appNames, sourceApp } from "./studio-app.mjs";

const repo = "ax2/zicode-studio-desktop";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const api = (path, ...args) => JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/" + path, ...args],
  { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).trim() || "null");
const workflows = [".github/workflows/windows-light-checks.yml", ".github/workflows/studio-app-checks.yml"];
const assert = (ok, message) => { if (!ok) throw Error(message); };

export function verifyPull(pr, files, { base, head, branch, changes }) {
  assert(pr.state === "open" && !pr.draft && pr.user.login === "github-actions[bot]" &&
    pr.head.repo.full_name === repo && pr.base.repo.full_name === repo &&
    pr.head.ref === branch && pr.head.sha === head && pr.base.ref === "main" &&
    pr.base.sha === base && pr.commits === 1, "Unexpected or stale upgrade PR");
  assert(files.length === changes.size && pr.changed_files === files.length &&
    files.every(file => file.status === "modified" && changes.has(file.filename)), "Unexpected PR changes");
}

// Require the exact PR runs, not merely similarly named statuses on another commit.
export function inspect(runs, { head, branch, number }) {
  return workflows.map(path => {
    const matches = runs.filter(run => run.path === path && run.head_sha === head && run.event === "pull_request" &&
      run.head_branch === branch && run.head_repository?.full_name === repo &&
      (!run.pull_requests?.length || run.pull_requests.some(pr => pr.number === number)));
    assert(matches.length <= 1, "Ambiguous check: " + path);
    const run = matches[0];
    if (!run || run.status !== "completed") return "wait";
    if (run.conclusion === "action_required") return run.id;
    assert(run.conclusion === "success", path + " did not pass: " + run.conclusion);
    return "passed";
  });
}

export function checkStatuses(checks, status) {
  assert(checks.total_count === checks.check_runs.length && checks.total_count >= workflows.length, "Incomplete check inventory");
  assert(status.total_count === status.statuses.length, "Incomplete commit status inventory");
  for (const run of checks.check_runs) {
    if (run.status !== "completed") return false;
    assert(run.conclusion === "success", run.name + " did not pass");
  }
  if (!status.total_count) return true;
  if (status.state === "pending") return false;
  assert(status.state === "success", "Commit status failed");
  return true;
}

function propose(base, target) {
  const changes = new Map();
  for (const name of target ? [target] : appNames) {
    const app = sourceApp(name);
    const pin = app.latest();
    if (!pin) continue;
    changes.set(app.lock, JSON.stringify(pin, null, 2) + "\n");
    console.log(name, app.pins().version, "->", pin.version, pin.sha256);
  }
  if (!changes.size) return null;
  const digest = createHash("sha256").update(JSON.stringify([...changes])).digest("hex");
  const branch = "automation/studio-apps-" + base.slice(0, 12) + "-" + digest.slice(0, 16);
  const existing = api("pulls?state=all&base=main&head=ax2:" + branch);
  if (existing.length) {
    if (existing[0].state !== "open") {
      console.log("Respecting closed upgrade PR", existing[0].number);
      return null;
    }
    return { number: existing[0].number, head: existing[0].head.sha, branch, base, changes };
  }
  const pins = [...changes.values()].map(value => JSON.parse(value));
  const title = "Update Studio apps · " + pins.map(p => p.id.slice(11) + " " + p.version).join(", ");
  const body = pins.map(p => {
    const name = p.id.slice(11);
    return "- [" + name + " v" + p.version + "](https://github.com/ax2/zicode-studio-" + name +
      "/releases/tag/v" + p.version + ") · SHA-256 " + p.sha256;
  }).join("\n");
  git("switch", "-c", branch);
  for (const [path, content] of changes) writeFileSync(path, content);
  git("add", "--", ...changes.keys());
  git("-c", "user.name=github-actions[bot]", "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
    "commit", "-m", title);
  const head = git("rev-parse", "HEAD");
  git("push", "origin", "HEAD:refs/heads/" + branch);
  const pr = api("pulls", "-f", "base=main", "-f", "head=" + branch, "-f", "title=" + title, "-f", "body=" + body);
  console.log(pr.html_url);
  return { number: pr.number, head, branch, base, changes };
}

function checkPull(plan) {
  const endpoint = "pulls/" + plan.number;
  const pr = api(endpoint);
  verifyPull(pr, api(endpoint + "/files"), plan);
  assert(api("git/ref/heads/main").object.sha === plan.base, "Main advanced, recheck against the new base");
  for (const [file, expected] of plan.changes) {
    const blob = api("contents/" + file + "?ref=" + plan.head);
    assert(blob.type === "file" && Buffer.from(blob.content, "base64").toString() === expected, "Lock changed: " + file);
  }
  assert(!pr.requested_reviewers.length && !pr.requested_teams.length &&
    !api(endpoint + "/reviews").some(review => review.state === "CHANGES_REQUESTED"), "Review pending");
  return pr;
}

async function run() {
  const base = git("rev-parse", "HEAD");
  assert(process.env.GITHUB_REPOSITORY === repo && process.env.GITHUB_REF === "refs/heads/main" &&
    ["schedule", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME) &&
    process.env.GITHUB_SHA === base && api("git/ref/heads/main").object.sha === base, "Only current main may propose upgrades");
  const plan = propose(base, process.env.APP);
  if (!plan) return console.log("No new upgrades");
  const { number, head } = plan;
  const approved = new Set();
  checkPull(plan);
  for (let attempt = 0; attempt < 165; attempt++) {
    await wait(15000);
    const { workflow_runs: runs } = api("actions/runs?event=pull_request&head_sha=" + head);
    const states = inspect(runs, plan);
    for (const id of states) {
      if (typeof id !== "number" || approved.has(id)) continue;
      checkPull(plan);
      api("actions/runs/" + id + "/approve", "-X", "POST");
      approved.add(id);
      console.log("Approved verified PR check", id);
    }
    if (!states.every(s => s === "passed")) continue;
    if (!checkStatuses(api("commits/" + head + "/check-runs?per_page=100"), api("commits/" + head + "/status?per_page=100"))) continue;
    const pr = checkPull(plan);
    if (pr.mergeable === null) continue;
    assert(pr.mergeable && pr.mergeable_state === "clean", "PR is not cleanly mergeable");
    const result = api("pulls/" + number + "/merge", "-X", "PUT", "-f", "sha=" + head, "-f", "merge_method=squash");
    assert(result.merged, "GitHub declined the merge");
    console.log("Merged", pr.html_url, result.sha);
    return;
  }
  throw Error("Upgrade checks timed out. Leaving PR open.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
