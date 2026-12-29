// Run only after the hosted lifecycle check. No downloaded code runs in this job.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { api, fingerprint, id, latest, manifests, repository } from "./winget.mjs";

const upstream = "repos/microsoft/winget-pkgs";
const fork = "repos/ax2/winget-pkgs";
const root = "manifests/z/ZiCode/Studio";

export function submit(tag, expected, request = api) {
  const release = latest(tag, request);
  assert.equal(tag, "v" + release.version);
  const files = manifests(release);
  assert.equal(fingerprint(files), expected, "Manifest differs from the Windows test");
  const { version } = release;
  const dir = root + "/" + version;
  const branch = "studio-" + version;
  const get = path => request(path, undefined, true);
  if (get(upstream + "/contents/" + dir)) return "Already indexed: " + dir;
  const prs = request(upstream + "/pulls?state=all&head=ax2:" + branch);
  if (prs.length) {
    assert(prs[0].state === "open" || prs[0].merged_at, "Previous submission closed. Review before retrying.");
    return prs[0].html_url;
  }
  const query = encodeURIComponent('repo:microsoft/winget-pkgs is:pr is:open in:title "' + id + '" "' + version + '"');
  const search = request("search/issues?q=" + query);
  assert(!search.incomplete_results && !search.total_count, "Check for competing WinGet submissions");
  const first = !get(upstream + "/contents/" + root);
  const info = request(fork);
  assert.equal(info.parent.full_name, "microsoft/winget-pkgs");
  assert(info.permissions.push, "Need write access to ax2/winget-pkgs");
  const title = (first ? "New package: " : "New version: ") + id + " version " + version;
  const ref = fork + "/git/ref/heads/" + branch;
  let head = get(ref);
  if (!head) {
    // The base is always Microsoft's branch. Do not sync or rewrite the user's fork.
    const base = request(upstream + "/git/ref/heads/master").object.sha;
    const parent = request(upstream + "/git/commits/" + base);
    const tree = Object.entries(files).map(([file, content]) => ({
      path: dir + "/" + file, mode: "100644", type: "blob", content,
    }));
    const next = request(fork + "/git/trees", { base_tree: parent.tree.sha, tree });
    const commit = request(fork + "/git/commits", { message: title, tree: next.sha, parents: [base] });
    head = request(fork + "/git/refs", { ref: "refs/heads/" + branch, sha: commit.sha });
  }
  // Also check a retry after branch creation, without overwriting any existing ref.
  const sha = head.object.sha;
  const change = request(fork + "/commits/" + sha);
  assert.equal(change.parents.length, 1);
  assert.deepEqual(change.files.map(f => f.filename).sort(), Object.keys(files).map(f => dir + "/" + f).sort());
  assert(change.files.every(f => f.status === "added"));
  for (const [file, text] of Object.entries(files)) {
    const blob = request(fork + "/contents/" + dir + "/" + file + "?ref=" + sha);
    assert.equal(Buffer.from(blob.content, "base64").toString(), text);
  }
  const compare = request(upstream + "/compare/master...ax2:" + branch);
  assert.equal(compare.ahead_by, 1);
  assert.equal(compare.commits[0].sha, sha);
  assert.equal(request(ref).object.sha, sha);
  assert.deepEqual(latest(tag, request), release);
  const body = [
    "Add the official [ZiCode Studio Desktop " + version + "](https://github.com/" + repository + "/releases/tag/" + tag + ") x64 per-user NSIS installer.",
    "Validated both manifests with WinGet, downloaded using winget download --manifest, and verified each SHA-256. Tested the declared NSIS switches for clean install and upgrade from the previous stable release, startup, and removal on a disposable Windows runner.",
    "On hosted Windows, winget install --manifest stalled before launching the installer after hash verification. Please confirm installation with the repository validation service.",
    "Only one package version is included. No development builds.",
    process.env.GITHUB_ACTIONS === "true" ? "Verification: https://github.com/" + repository + "/actions/runs/" + process.env.GITHUB_RUN_ID : "",
  ].filter(Boolean).join("\n\n");
  const pr = request(upstream + "/pulls", { title, head: "ax2:" + branch, base: "master", body });
  assert.equal(pr.head.sha, sha);
  return pr.html_url;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(submit(process.argv[2], process.argv[3]));
}
