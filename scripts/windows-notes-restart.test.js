// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { assertNotesRestartPhase, assertNotesRestartProof, isolatedNotesFixture, verifyNotesRestartCandidate } from "./verify-windows-notes-restart.mjs";

const debug = "http://127.0.0.1:37110";
const initial = "http://127.0.0.1:37115";
const changed = "http://127.0.0.1:37116";
const seed = { plaintextBytes: 8 * 1024 * 1024, draftSha256: "a".repeat(64), attachmentSha256: "b".repeat(64) };
const proof = { draftSha256: seed.draftSha256, attachmentSha256: seed.attachmentSha256,
  compactKey: true, unreadable: 0, attachmentViewer: true, savedBodyUnchanged: true, neighborUnchanged: true };
let profile;

afterEach(async () => {
  vi.unstubAllGlobals();
  if (profile) await rm(profile, { recursive: true, force: true });
  profile = undefined;
});

async function markedProfile() {
  profile = await mkdtemp(join(tmpdir(), "studio-notes-fixture-"));
  await writeFile(join(profile, "profile.json"), JSON.stringify({ schemaVersion: 1, kind: "zicode-isolated-desktop" }));
  const webview = join(profile, "data", "webview", "EBWebView");
  await mkdir(webview, { recursive: true });
  await writeFile(join(webview, "DevToolsActivePort"), "37110\r\nowned-webview\r\n");
}

it("rejects profiles without the correct isolation marker or their own debugger port", async () => {
  await markedProfile();
  await expect(isolatedNotesFixture(profile, new URL(debug))).resolves.toBe(join(profile, "qa-notes-restart-fixture.json"));
  await expect(isolatedNotesFixture(profile, new URL(changed))).rejects.toThrow(/debugger port/);
  await writeFile(join(profile, "profile.json"), JSON.stringify({ schemaVersion: 1, kind: "ordinary" }));
  await expect(isolatedNotesFixture(profile, new URL(debug))).rejects.toThrow(/profile marker/);
});

it("requires an exact boundary, matching migration receipt and a different Host port on reopen", () => {
  const fixture = { ...seed, initialOrigin: initial };
  const migration = { phase: "migrate", origin: initial, initialOrigin: initial, ...proof };
  expect(() => assertNotesRestartPhase("migrate", changed, fixture, null)).toThrow(/reopen the origin/);
  expect(() => assertNotesRestartPhase("reopen", initial, fixture, migration)).toThrow(/different Host port/);
  expect(() => assertNotesRestartPhase("reopen", changed, fixture, null)).toThrow(/Migration receipt/);
  expect(() => assertNotesRestartPhase("reopen", changed, { ...fixture, plaintextBytes: 23 }, migration)).toThrow(/exactly 8 MiB/);
  expect(() => assertNotesRestartPhase("reopen", changed, fixture, migration)).not.toThrow();
});

it.each(Object.keys(proof))("fails when %s does not match the required persisted result", key => {
  expect(() => assertNotesRestartProof({ ...proof, [key]: "mismatch" }, seed)).toThrow();
});

it("writes one seed and migration receipt and checks the full candidate evidence after the port changes", async () => {
  await markedProfile();
  const asset = "Owned packaged Notes test bytes";
  const assetSha = createHash("sha256").update(asset).digest("hex");
  let host = new URL(initial);
  let observation = seed;
  const calls = [];
  vi.stubGlobal("fetch", vi.fn(async url => {
    const target = new URL(url);
    if (target.origin === debug && target.pathname === "/json/list") {
      return Response.json([{ type: "page", url: new URL("/app/workspaces/notes/sessions/test", host).href,
        webSocketDebuggerUrl: `ws://${new URL(debug).host}/devtools/page/owned` }]);
    }
    expect(target.origin).toBe(host.origin);
    if (target.pathname === "/health") return Response.json({ status: "ok", protocolVersion: 2, lanAccessEnabled: false });
    if (target.pathname === "/native/react/notes.js") return new Response(asset);
    throw new Error("Unexpected verification request");
  }));
  vi.stubGlobal("WebSocket", class extends EventTarget {
    constructor(endpoint) {
      super();
      expect(endpoint.href).toBe(`ws://${new URL(debug).host}/devtools/page/owned`);
      queueMicrotask(() => this.dispatchEvent(new Event("open")));
    }
    send(message) {
      const { method, params } = JSON.parse(message);
      expect(method).toBe("Runtime.evaluate");
      expect(params.expression).toContain(`location.origin === "${host.origin}"`);
      expect(params.expression).toContain("probeNotesRestart");
      calls.push(host.origin);
      this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ id: 1, result: { result: { value: observation } } }) }));
    }
    close() {}
  });

  await expect(verifyNotesRestartCandidate("seed", debug, initial, profile, assetSha)).resolves.toMatchObject({
    phase: "seed", origin: initial, plaintextBytes: seed.plaintextBytes,
  });
  const seeded = JSON.parse(await readFile(join(profile, "qa-notes-restart-fixture.json"), "utf8"));
  expect(seeded).toEqual({ ...seed, initialOrigin: initial });
  await expect(verifyNotesRestartCandidate("seed", debug, initial, profile, assetSha)).rejects.toThrow(/already has a Notes restart fixture/);

  observation = proof;
  await expect(verifyNotesRestartCandidate("migrate", debug, initial, profile, assetSha)).resolves.toMatchObject({ phase: "migrate", ...proof });
  await expect(verifyNotesRestartCandidate("reopen", debug, initial, profile, assetSha)).rejects.toThrow(/different Host port/);
  host = new URL(changed);
  await expect(verifyNotesRestartCandidate("reopen", debug, changed, profile, assetSha)).resolves.toMatchObject({ phase: "reopen", origin: changed, ...proof });
  expect(calls).toEqual([initial, initial, changed]);
});
