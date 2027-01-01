// Both jobs independently reconstruct the expected release. Keep the publishing
// job independent of package installs and any code from application branches.
import assert from "node:assert/strict";
import { stable, validatePin } from "./studio-sdk.mjs";

export const desktop = "ax2/zicode-studio-desktop";
export const upstreams = ["sdk", "blog", "browser", "mail", "notes", "tools", "visual-assets"];
export const repo = name => name === "tools" ? "ax2/zicode-tools" : "ax2/zicode-studio-" + name;
export const commit = /^[0-9a-f]{40}$/;

export function developmentBuild(base, run, attempt) {
  assert(stable(base));
  const [major, minor, patch] = base.split(".").map(Number);
  assert([major, minor, patch + 1].every(n => n <= 65535));
  assert(Number.isSafeInteger(run) && run > 0 && Number.isSafeInteger(attempt) && attempt >= 1 && attempt <= 10);
  const serial = (run - 1) * 10 + attempt;
  assert(serial <= 65535, "Development build serial out of range");
  const next = [major, minor, patch + 1].join(".");
  const version = next + "-dev." + serial;
  return {
    tag: "dev-" + next + "." + serial, version,
    installer: "ZiCode.Studio.Desktop_" + version + "_x64-setup.exe",
  };
}

export function checkDispatch(env, head) {
  assert.equal(env.GITHUB_ACTIONS, "true");
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_REPOSITORY, desktop);
  assert.equal(env.GITHUB_REF, "refs/heads/stable");
  assert.match(head, commit);
  assert.equal(head, env.GITHUB_SHA, "Build must use the dispatched stable commit");
}

export function manifest(head, snapshots, run, attempt, base) {
  assert.match(head, commit);
  assert.deepEqual(snapshots.map(entry => entry.name), upstreams);
  const sources = snapshots.map(({ name, pin }) => ({
    repository: repo(name), branch: "main", ...pin,
  }));
  return {
    format: 1, channel: "development", ...developmentBuild(base, run, attempt),
    desktop: { repository: desktop, branch: "stable", revision: head, version: base },
    sources,
  };
}

export function validateManifest(doc, env, head, base) {
  checkDispatch(env, head);
  const pins = upstreams.map((name, i) => {
    const { repository, branch, ...pin } = doc.sources[i];
    assert.equal(repository, repo(name));
    assert.equal(branch, "main");
    assert(stable(pin.version));
    assert.match(pin.revision, commit);
    assert.match(pin.sha256, /^[0-9a-f]{64}$/);
    const schema = name === "sdk"
      ? { id: "@zicode/studio-sdk", contract: "1.0.0" }
      : { id: "com.zicode." + name, sdk: "1.0.0" };
    assert.deepEqual(pin, {
      format: 1, ...schema, version: pin.version, revision: pin.revision, sha256: pin.sha256,
    });
    if (name === "sdk") validatePin(pin);
    return { name, pin };
  });
  assert.deepEqual(doc, manifest(head, pins, Number(env.GITHUB_RUN_NUMBER), Number(env.GITHUB_RUN_ATTEMPT), base));
}
