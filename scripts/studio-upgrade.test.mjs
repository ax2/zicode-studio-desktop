import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { appNames, sourceApp } from "./studio-app.mjs";
import { verifyPull, inspect, checkStatuses, upgradeApps, verifyCommit } from "./studio-upgrade.mjs";

const repo = { full_name: "ax2/zicode-studio-desktop" };
const plan = { number: 1, base: "base", head: "head", branch: "automation/test", lock: "studio-blog.lock.json", tree: "blog-tree" };
const pr = { user: { login: "github-actions[bot]" }, state: "open", draft: false, commits: 1, changed_files: 1,
  base: { repo, ref: "main", sha: plan.base }, head: { repo, ref: plan.branch, sha: plan.head } };
const files = [{ filename: "studio-blog.lock.json", status: "modified" }];
const runs = ["windows-light-checks", "studio-app-checks"].map((name, i) => ({
  path: ".github/workflows/" + name + ".yml", id: 15 + i, head_repository: repo,
  head_sha: plan.head, head_branch: plan.branch, event: "pull_request", pull_requests: [{ number: 1 }],
  status: "completed", conclusion: "success",
}));

test("all app sources are restored and excluded from the main Git tree", () => {
  const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\0"));
  for (const name of appNames) {
    const app = sourceApp(name);
    for (const key of Object.keys(app.verify().files)) {
      const file = app.destination(key);
      assert.equal(tracked.has(file), false, file);
    }
  }
});

test("only a current single bot commit containing just the proposed lock is eligible", () => {
  verifyPull(pr, files, plan);
  for (const patch of [{ draft:true }, { commits:2 }, { state:"closed" }, { user:{login:"other"} },
    { head:{...pr.head,sha:"changed"} }, { base:{...pr.base,sha:"advanced"} },
    { head:{...pr.head,repo:{full_name:"fork"}} }]) {
    assert.throws(() => verifyPull({ ...pr, ...patch }, files, plan));
  }
  assert.throws(() => verifyPull(pr, [{...files[0],filename:"package.json"}], plan));
  assert.throws(() => verifyPull(pr, [{...files[0],status:"removed"}], plan));
  assert.throws(() => verifyPull(pr, [{...files[0],filename:"studio-mail.lock.json"}], plan));
  assert.throws(() => verifyPull({...pr,changed_files:2}, [...files,{...files[0],filename:"studio-mail.lock.json"}], plan));
  assert.throws(() => verifyPull(pr, [{...files[0],filename:"package.json"}], {...plan,lock:"package.json"}));
});

test("waits for both exact workflows, rejects failures and approves only the expected runs", () => {
  assert.deepEqual(inspect(runs, plan), ["passed","passed"]);
  const run = runs[0];
  assert.deepEqual(inspect([{...run,conclusion:"action_required"}],plan), [15,"wait"]);
  for (const patch of [{event:"push"},{head_sha:"other"},{pull_requests:[{number:2}]},{head_repository:{full_name:"fork"}}]) {
    assert.deepEqual(inspect([{...run,...patch}],plan), ["wait","wait"]);
  }
  for (const conclusion of ["failure","cancelled","timed_out","skipped"])
    assert.throws(() => inspect([{...run,conclusion}],plan));
  assert.throws(() => inspect([...runs,run],plan));
});

test("no merge on missing, failed or pending external gates", () => {
  const checks = { total_count: 2, check_runs: runs };
  const empty = { total_count:0, statuses:[] };
  assert.equal(checkStatuses(checks,empty), true);
  assert.throws(() => checkStatuses({...checks,total_count:3},empty));
  assert.throws(() => checkStatuses(checks,{total_count:1,statuses:[{}],state:"failure"}));
  assert.equal(checkStatuses(checks,{total_count:1,statuses:[{}],state:"pending"}),false);
  assert.throws(() => checkStatuses({total_count:3,check_runs:[...runs,{status:"completed",conclusion:"failure"}]},empty));
});

test("only the exact proposed tree on a single verified parent may advance the base", () => {
  const commit = { parents: [{sha:plan.base}], tree: {sha:plan.tree} };
  verifyCommit(commit, plan);
  assert.throws(() => verifyCommit({...commit,tree:{sha:"unexpected"}}, plan));
  assert.throws(() => verifyCommit({...commit,parents:[{sha:"different"}]}, plan));
  assert.throws(() => verifyCommit({...commit,parents:[...commit.parents,{sha:"other"}]}, plan));
});

test("bad releases and failed checks leave other proposals independent", async () => {
  let base = "main";
  const proposed = [], checked = [], commits = new Map();
  await assert.rejects(upgradeApps(base, "", {
    main: () => base,
    propose(parent, name) {
      proposed.push([name,parent]);
      if (name === "blog") throw Error("bad digest");
      if (name === "notes") return null;
      return {base:parent, name, tree:"tree-" + name};
    },
    async checkAndMerge({base:parent, name, tree}) {
      checked.push(name);
      if (name === "mail") throw Error("failed checks");
      base = "squash-" + name;
      commits.set(base, {parents:[{sha:parent}],tree:{sha:tree}});
      return base;
    },
    commit: sha => commits.get(sha),
  }), error => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map(e => e.message), ["blog: bad digest", "mail: failed checks"]);
    return true;
  });
  assert.deepEqual(proposed, [["blog","main"],["browser","main"],["mail","squash-browser"],
    ["notes","squash-browser"],["visual-assets","squash-browser"]]);
  assert.deepEqual(checked, ["browser","mail","visual-assets"]);
  assert.equal(base, "squash-visual-assets");
});

test("a targeted run checks just the requested app and never falls back to all apps", async () => {
  const seen = [];
  const actions = { main: () => "base", propose: (_, name) => {seen.push(name); return null;} };
  await upgradeApps("base", "mail", actions);
  await assert.rejects(upgradeApps("base", "other", actions), /Unknown Studio app/);
  assert.deepEqual(seen, ["mail"]);
});

test("external base changes and unexpected squash contents stop the batch", async () => {
  for (const mode of ["external", "tampered"]) {
    let base = "main";
    const seen = [];
    await assert.rejects(upgradeApps(base, "", {
      main: () => base,
      propose(parent, name) {
        seen.push(name);
        return {base:parent, tree:"expected"};
      },
      async checkAndMerge() {
        base = mode === "external" ? "another-commit" : "squash";
        return "squash";
      },
      commit: () => ({parents:[{sha:"main"}],tree:{sha:mode === "external" ? "expected" : "tampered"}}),
    }), mode === "external" ? /Main advanced/ : /Unexpected parent or tree/);
    assert.deepEqual(seen, ["blog"]);
  }
});
