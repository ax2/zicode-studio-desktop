// Only run on trusted main. This process never installs or executes upstream code.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { appNames, sourceApp } from "./studio-app.mjs";

const repo = "ax2/zicode-studio-desktop";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const api = (path, ...args) => JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/" + path, ...args],
  { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }).trim() || "null");
const post = (path, data) => JSON.parse(execFileSync("gh", ["api", "repos/" + repo + "/" + path, "-X", "POST", "--input", "-"],
  { encoding: "utf8", input: JSON.stringify(data) }));
const main = () => api("git/ref/heads/main").object.sha;
const workflows = [".github/workflows/windows-light-checks.yml", ".github/workflows/studio-app-checks.yml"];
const assert = (ok, message) => { if (!ok) throw Error(message); };

export function verifyPull(pr, files, { base, head, branch, lock }) {
  assert(pr.state === "open" && !pr.draft && pr.user.login === "github-actions[bot]" &&
    pr.head.repo.full_name === repo && pr.base.repo.full_name === repo &&
    pr.head.ref === branch && pr.head.sha === head && pr.base.ref === "main" &&
    pr.base.sha === base && pr.commits === 1, "Unexpected or stale upgrade PR");
  assert(files.length === 1 && pr.changed_files === 1 && files[0].status === "modified" &&
    files[0].filename === lock && appNames.some(name => lock === sourceApp(name).lock), "Unexpected PR changes");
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

// Build one lock directly on the verified base tree. Never check out a PR or mix
// uncommitted files from an earlier, possibly failed, proposal into another app.
function propose(base, name) {
  const app = sourceApp(name);
  const pin = app.latest();
  if (!pin) return null;
  assert(main() === base, "Main advanced while verifying the release");
  const lock = app.lock;
  const content = JSON.stringify(pin, null, 2) + "\n";
  const digest = createHash("sha256").update(JSON.stringify([[lock, content]])).digest("hex");
  const branch = "automation/studio-apps-" + base.slice(0, 12) + "-" + digest.slice(0, 16);
  console.log(name, app.pins().version, "->", pin.version, pin.sha256);
  const existing = api("pulls?state=all&base=main&head=ax2:" + branch);
  if (existing.length && existing[0].state !== "open") {
    console.log("Respecting closed upgrade PR", existing[0].number);
    return null;
  }
  const tree = post("git/trees", {
    base_tree: api("git/commits/" + base).tree.sha,
    tree: [{ path: lock, type: "blob", mode: "100644", content }],
  }).sha;
  const plan = { branch, base, lock, content, tree };
  if (existing.length) return { ...plan, number: existing[0].number, head: existing[0].head.sha };

  const title = "Update Studio " + name + " to " + pin.version;
  const body = "[" + name + " v" + pin.version + "](https://github.com/ax2/zicode-studio-" + name +
    "/releases/tag/v" + pin.version + ") · SHA-256 " + pin.sha256;
  // Retry a transient PR creation failure without force-pushing an existing branch.
  const ref = "refs/heads/" + branch;
  const found = api("git/matching-refs/heads/" + branch).find(entry => entry.ref === ref);
  let head = found?.object.sha;
  if (head) verifyCommit(api("git/commits/" + head), plan);
  else {
    head = post("git/commits", { message: title, tree, parents: [base] }).sha;
    post("git/refs", { ref, sha: head });
  }
  const pr = post("pulls", { base: "main", head: branch, title, body });
  console.log(pr.html_url);
  return { ...plan, number: pr.number, head };
}

export function verifyCommit(commit, { base, tree }) {
  assert(commit.parents.length === 1 && commit.parents[0].sha === base && commit.tree.sha === tree,
    "Unexpected parent or tree for single-app upgrade");
}

function checkPull(plan) {
  const endpoint = "pulls/" + plan.number;
  const pr = api(endpoint);
  verifyPull(pr, api(endpoint + "/files"), plan);
  assert(main() === plan.base, "Main advanced, recheck against the new base");
  verifyCommit(api("git/commits/" + plan.head), plan);
  const blob = api("contents/" + plan.lock + "?ref=" + plan.head);
  assert(blob.type === "file" && Buffer.from(blob.content, "base64").toString() === plan.content,
    "Unexpected lock contents: " + plan.lock);
  const reviews = api(endpoint + "/reviews?per_page=100");
  assert(!pr.requested_reviewers.length && !pr.requested_teams.length && reviews.length < 100 &&
    !reviews.some(review => review.state === "CHANGES_REQUESTED"), "Review pending or incomplete");
  return pr;
}

async function checkAndMerge(plan) {
  const { number, head } = plan;
  const approved = new Set();
  checkPull(plan);
  for (let attempt = 0; attempt < 165; attempt++) {
    await wait(15000);
    const { workflow_runs: runs } = api("actions/runs?event=pull_request&head_sha=" + head + "&per_page=100");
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
    return result.sha;
  }
  throw Error("Upgrade checks timed out. Leaving PR open.");
}

// A failed release or PR should not hold unrelated apps back. A changed base
// can affect all of them, so only continue from a verified squash of our own PR.
export async function upgradeApps(base, target, actions = { main, propose, checkAndMerge, commit: sha => api("git/commits/" + sha) }) {
  const failures = [];
  if (target) assert(appNames.includes(target), "Unknown Studio app");
  for (const name of target ? [target] : appNames) {
    assert(actions.main() === base, "Main advanced, retry with the new base");
    let plan, merged;
    try {
      plan = actions.propose(base, name);
      if (!plan) continue;
      merged = await actions.checkAndMerge(plan);
    } catch (error) {
      failures.push(new Error(name + ": " + error.message));
      console.error("Could not upgrade", name, error.message);
      continue;
    }
    verifyCommit(actions.commit(merged), plan);
    base = merged;
  }
  if (failures.length) throw new AggregateError(failures, "Some Studio upgrades failed");
}

async function run() {
  const base = git("rev-parse", "HEAD");
  assert(process.env.GITHUB_REPOSITORY === repo && process.env.GITHUB_REF === "refs/heads/main" &&
    ["schedule", "workflow_dispatch"].includes(process.env.GITHUB_EVENT_NAME) &&
    process.env.GITHUB_SHA === base, "Only current main may propose upgrades");
  await upgradeApps(base, process.env.APP);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await run();
