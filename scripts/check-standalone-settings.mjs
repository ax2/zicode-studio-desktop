// Run against trusted local checkouts after each app has restored its SDK.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const root = resolve(process.argv[2]);
const binaries = resolve(process.argv[3] || root);
const home = mkdtempSync(join(tmpdir(), "studio-standalone-"));
const profile = join(home, "scenes", createHash("sha256").update("programming").digest("hex").slice(0,32));
mkdirSync(profile, { recursive: true });
process.env.ZICODE_STUDIO_SETTINGS_ROOT = home;
process.env.ZICODE_STUDIO_SCENE = "programming";
const apps = ["blog", "browser", "mail", "notes", "visual-assets", "tools"];
const models = apps.map(app => ({ provider: "fixture", modelId: app, name: app,
  fingerprint: "1".repeat(64), apiKey: "PRIVATE", baseUrl: "PRIVATE" }));
const bindings = Object.fromEntries(apps.map((app, i) => [app, { selection: models[i] }]));
writeFileSync(join(profile, "standalone-settings.json"), JSON.stringify({
  version: 1, scene: "programming", theme: "night", locale: "en",
  catalog: { models, effective: models[0], bindings },
}));

async function inspect(app, origin, mode) {
  const url = new URL("/__studio/settings", origin);
  const options = { method: "POST", headers: { origin: url.origin, "X-Studio-Settings": "1" } };
  const res = await fetch(url, options);
  assert.equal(res.status, 200);
  const settings = await res.json();
  assert.equal(settings.theme, "night");
  assert.equal(settings.locale, "en");
  assert.equal(settings.effective.modelId, app);
  assert.equal(settings.defaultModel.modelId, "blog");
  assert.doesNotMatch(JSON.stringify(settings), /PRIVATE|bindings/);
  const update = change => fetch(new URL("/__studio/model-preferences", origin), {
    ...options, headers:{...options.headers,"Content-Type":"application/json"},
    body: JSON.stringify({action:"save", scene:"programming",kind:"text",...change}),
  });
  assert.equal(settings.app, app);
  const candidate = models[(apps.indexOf(app)+1)%apps.length];
  const selection = {mode:"studio",provider:candidate.provider,modelId:candidate.modelId};
  const saved = await (await update({choice:selection,revision:settings.preferences.revision})).json();
  assert.equal(saved.effective.modelId,candidate.modelId);
  assert.equal((await update({choice:{mode:"default"},revision:settings.preferences.revision})).ok,false);
  const reset = await (await update({choice:{mode:"default"},revision:saved.preferences.revision})).json();
  assert.equal(reset.effective.modelId,"blog");
  await update({choice:{mode:"studio",provider:"fixture",modelId:app},revision:reset.preferences.revision});
  options.headers.origin = "http://example.invalid";
  assert.equal((await fetch(url, options)).status, 403);
  console.log(app, mode, "passed");
}
try {
  for (const app of apps) {
    const repository = app === "tools" ? "zicode-tools" : `zicode-studio-${app}`;
    const dir = join(root, repository);
    const load = file => import(pathToFileURL(join(dir, file)).href);
    const { createServer, preview } = await load("node_modules/vite/dist/node/index.js");
    const config = { root: dir, logLevel: "error", configFile: join(dir, "vite.config.mjs") };
    process.env.CARGO_TARGET_DIR = join(binaries, repository, "native/target");
    process.env[`STUDIO_${app.replace("-", "_").toUpperCase()}_DEV_DIR`] = join(home, app);
    for (const mode of ["development", "native"]) {
      const server = await createServer({ ...config, mode, server: { hmr: false, open: false },
        optimizeDeps: { noDiscovery: true, include: [] } });
      try {
        server.httpServer.listen(0, "127.0.0.1");
        await once(server.httpServer, "listening");
        await inspect(app, `http://127.0.0.1:${server.httpServer.address().port}`, mode);
      } finally { await server.close(); }
    }
    const built = await preview({ ...config, preview: { host: "127.0.0.1", open: false, port: 0 } });
    try {
      await inspect(app, `http://127.0.0.1:${built.httpServer.address().port}`, "preview");
    } finally { await built.close(); }
    if (app === "blog") {
      const { host } = await load("standalone/host.mjs");
      const editor = await host({ home: join(home, "editor"), port: 0 });
      try { await inspect(app, editor.url, "workbench"); } finally { await editor.close(); }
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
