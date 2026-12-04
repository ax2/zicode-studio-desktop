// bun scripts/verify-windows-notes-restart.mjs <seed|migrate|reopen> <debugUrl> <hostUrl> <isolatedProfile> <notesJsSha256>
// Use the same owned profile throughout. Keep the Host port for migrate, then force a different loopback port for reopen.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectInstalledShell, localOrigin } from "./verify-windows-installed-shell.mjs";
import { probeNotesRestart } from "./windows-notes-restart-probe.mjs";

const phases = ["seed", "migrate", "reopen"];
const exactLegacyBytes = 8 * 1024 * 1024;
const sha256 = data => createHash("sha256").update(data).digest("hex");

async function readRegular(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw Error("Expected a regular isolated verification file");
  return readFile(path);
}

export async function isolatedNotesFixture(profile, debuggerUrl) {
  assert.ok(isAbsolute(profile), "Expected an absolute isolated profile directory");
  const info = await lstat(profile);
  assert.ok(info.isDirectory() && !info.isSymbolicLink(), "Expected a local isolated profile directory");
  assert.deepEqual(JSON.parse(await readRegular(join(profile, "profile.json"))), {
    schemaVersion: 1, kind: "zicode-isolated-desktop",
  }, "The candidate profile marker is missing or does not identify an isolated desktop");
  const port = (await readRegular(join(profile, "data", "webview", "EBWebView", "DevToolsActivePort"))).toString("utf8").split(/\r?\n/)[0];
  assert.equal(port, debuggerUrl.port, "The debugger port does not belong to the marked profile");
  return join(profile, "qa-notes-restart-fixture.json");
}

export function assertNotesRestartPhase(phase, origin, fixture, migration) {
  assert.ok(phases.includes(phase), "Expected a seed, migrate or reopen phase");
  if (phase === "seed") return;
  assert.equal(fixture.plaintextBytes, exactLegacyBytes, "The legacy draft must be exactly 8 MiB");
  const initial = localOrigin(fixture.initialOrigin).origin;
  if (phase === "migrate") assert.equal(origin, initial, "Legacy migration must reopen the origin that holds IndexedDB");
  else {
    assert.notEqual(origin, initial, "The restart must use a different Host port");
    assert.ok(migration?.phase === "migrate" && migration.initialOrigin === initial && migration.origin === initial,
      "Migration receipt does not match the seeded Host origin");
    assertNotesRestartProof(migration, fixture);
  }
}

export function assertNotesRestartProof(observed, fixture) {
  assert.equal(observed.draftSha256, fixture.draftSha256, "The recovered draft body did not match its seed SHA-256");
  assert.equal(observed.attachmentSha256, fixture.attachmentSha256, "The recovered attachment bytes did not match their seed SHA-256");
  assert.equal(observed.compactKey, true, "The installed candidate did not use the compact legacy key");
  assert.equal(observed.unreadable, 0, "Some drafts could not be decrypted");
  assert.equal(observed.attachmentViewer, true, "The real Notes preview did not display the attachment");
  assert.equal(observed.savedBodyUnchanged, true, "The saved note changed while opening the recovery copy");
  assert.equal(observed.neighborUnchanged, true, "Switching to the neighboring note did not preserve its content");
}

export async function verifyNotesRestartCandidate(phase, debugUrl, hostUrl, profile, expectedNotesSha256) {
  assert.ok(phases.includes(phase), "Expected a seed, migrate or reopen phase");
  const debug = localOrigin(debugUrl);
  const host = localOrigin(hostUrl);
  assert.notEqual(debug.origin, host.origin, "The Host and debugger must have distinct loopback listeners");
  const fixtureFile = await isolatedNotesFixture(profile, debug);
  const migrationFile = join(profile, "qa-notes-restart-migration.json");
  if (phase === "seed") {
    const prior = await lstat(fixtureFile).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    assert.equal(prior, undefined, "This isolated profile already has a Notes restart fixture");
  }
  const fixture = phase === "seed" ? null : JSON.parse(await readRegular(fixtureFile));
  const migration = phase === "reopen" ? JSON.parse(await readRegular(migrationFile)) : null;
  assertNotesRestartPhase(phase, host.origin, fixture, migration);

  const fetchFromHost = name => fetch(new URL(name, host), { redirect: "error", signal: AbortSignal.timeout(3500) });
  const health = await fetchFromHost("health");
  const identity = await health.json();
  assert.ok(health.ok && identity.status === "ok" && identity.protocolVersion === 2 && identity.lanAccessEnabled === false,
    "Expected the isolated Studio Host without LAN access");
  assert.match(expectedNotesSha256 ?? "", /^[a-f0-9]{64}$/i, "Pass the packaged Notes asset SHA-256 from the candidate launcher");
  const resource = await fetchFromHost("native/react/notes.js");
  assert.ok(resource.ok, "The installed Host did not serve its Notes asset");
  const notesAssetSha256 = sha256(Buffer.from(await resource.arrayBuffer()));
  assert.equal(notesAssetSha256, expectedNotesSha256.toLowerCase(), "The served Notes frontend differs from the candidate asset");
  if (phase === "reopen") assert.equal(notesAssetSha256, migration.notesAssetSha256,
    "Migration and restart must use the same packaged Notes frontend");

  const observed = await inspectInstalledShell(debug.href, host.href, probeNotesRestart, phase, fixture);
  if (phase === "seed") {
    assert.equal(observed.plaintextBytes, exactLegacyBytes);
    assert.match(observed.draftSha256, /^[a-f0-9]{64}$/);
    assert.match(observed.attachmentSha256, /^[a-f0-9]{64}$/);
    await writeFile(fixtureFile, JSON.stringify({ ...observed, initialOrigin: host.origin }), { flag: "wx" });
    return { phase, origin: host.origin, notesAssetSha256, plaintextBytes: exactLegacyBytes };
  }
  assertNotesRestartProof(observed, fixture);
  const receipt = { phase, origin: host.origin, initialOrigin: localOrigin(fixture.initialOrigin).origin,
    notesAssetSha256, plaintextBytes: fixture.plaintextBytes, ...observed };
  if (phase === "migrate") await writeFile(migrationFile, JSON.stringify(receipt), { flag: "wx" });
  return receipt;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await verifyNotesRestartCandidate(...process.argv.slice(2))));
}
