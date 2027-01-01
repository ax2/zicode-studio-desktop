// Run against the same bundled Bun and Pi that the Windows installer ships.
// Only synthetic credentials and a loopback OpenAI-compatible fixture are used.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { smokeRuntimeEnvironment } from "./smoke-runtime-environment.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const resources = resolve(process.argv[2] || join(root, "src-tauri/resources"));
const extensions = resolve(process.argv[3] || join(root, "extensions/dist"));
const executable = name => join(resources, name, process.platform === "win32" ? `${name}.exe` : name);
const scratch = join(root, ".cache/task-scratch");
await mkdir(scratch, { recursive: true });
const directory = await mkdtemp(join(scratch, "studio-models-"));
const fixture = "studio-fixture";
const secret = `fake-${randomUUID()}`;
const replacement = `fake-${randomUUID()}`;
const noKeys = text => assert(!text.includes(secret) && !text.includes(replacement), "synthetic key left private input");
const environment = { ...smokeRuntimeEnvironment(directory), TEMP: directory, TMP: directory };
let credentials = [];
let catalogs = 0;
const completions = [];
const server = createServer(async (req, res) => {
  if (req.url === "/v1/models" && req.method === "GET") {
    catalogs++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: [{ id: "fixture-one" }, { id: "fixture-two" }] }));
    return;
  }
  if (req.url !== "/v1/chat/completions" || req.method !== "POST") {
    res.writeHead(404).end();
    return;
  }
  let content = "";
  for await (const chunk of req) content += chunk;
  const { model } = JSON.parse(content);
  completions.push({ model, first: req.headers.authorization === `Bearer ${secret}`, rotated: req.headers.authorization === `Bearer ${replacement}` });
  res.setHeader("content-type", "text/event-stream");
  for (const [delta, finish_reason] of [[{ role: "assistant", content: "fixture response" }, null], [{}, "stop"]]) {
    res.write(`data: ${JSON.stringify({ id: "local", object: "chat.completion.chunk", model, created: 1,
      choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
  }
  res.end("data: [DONE]\n\n");
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;

async function worker(op, params = {}, expected = true) {
  const env = { ...environment, PI_DESKTOP_MODEL_SERVICE: "1", PI_DESKTOP_SCENE_ID: "programming" };
  // Match the production worker's OS-only launch environment.
  for (const name of Object.keys(env)) if (["path", "comspec", "pathext"].includes(name.toLowerCase())) delete env[name];
  const child = spawn(executable("bun"), ["--no-install", "--no-env-file", join(extensions, "studio-model-service.mjs")], {
    cwd: extensions, env, windowsHide: true, timeout: 35_000,
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  const done = once(child, "close");
  child.stdin.end(JSON.stringify({ op, params, credentials }));
  const [exit] = await done;
  noKeys(stdout + stderr);
  assert.equal(exit, 0, `settings worker ${op} did not complete`);
  const reply = JSON.parse(stdout);
  assert.equal(reply.ok, expected, `${op} returned ${reply.error ?? "unexpected success"}`);
  return expected ? reply.data : reply.error;
}

function startChat() {
  const marker = `studio-models/${randomUUID()}`;
  const chat = spawn(executable("pi"), ["--mode", "rpc", "--no-session", "--no-extensions", "--no-skills",
    "--no-prompt-templates", "--no-themes", "--extension", join(extensions, "picot-bridge.mjs")], {
    env: { ...environment, PI_DESKTOP_MODEL_RELOAD: marker, PI_DESKTOP_CREDENTIAL_BROKER: "system" },
    cwd: directory, windowsHide: true,
  });
  const waiting = new Map();
  const exited = once(chat, "close");
  const send = frame => chat.stdin.write(`${JSON.stringify(frame)}\n`);
  chat.stderr.on("data", bytes => noKeys(String(bytes)));
  createInterface({ input: chat.stdout }).on("line", line => {
    noKeys(line);
    const frame = JSON.parse(line);
    if (frame.type === "response") waiting.get(frame.id)?.(frame);
    if (frame.type !== "extension_ui_request") return;
    if (frame.method === "input" && frame.title === marker) {
      send({ type: "extension_ui_response", id: frame.id, value: JSON.stringify(credentials) });
    } else if (frame.method === "notify" && frame.message?.includes("__picotConfig")) {
      const result = JSON.parse(frame.message);
      waiting.get(result.__picotConfig)?.(result);
    }
  });
  const wait = (id, op) => new Promise((done, reject) => {
    const timer = setTimeout(() => reject(Error(`Pi timed out during ${op}`)), 25_000);
    waiting.set(id, value => { clearTimeout(timer); waiting.delete(id); done(value); });
  });
  const rpc = async (type, params = {}) => {
    const id = randomUUID();
    const result = wait(id, type);
    send({ type, id, ...params });
    const reply = await result;
    assert.equal(reply.success, true, `Pi rejected ${type}`);
    return reply.data;
  };
  return {
    rpc,
    async reload() {
      const id = `cfg-${randomUUID()}`;
      const [reply] = await Promise.all([wait(id, "reload"), rpc("prompt", {
        message: `/picot-config ${JSON.stringify({ id, op: "reload_studio_models" })}`,
      })]);
      assert.equal(reply.ok, true, "Pi did not reload the scene model registry");
    },
    async stop() {
      chat.stdin.end();
      const timer = setTimeout(() => chat.kill(), 6_000);
      try { assert.equal((await exited)[0], 0, "Pi did not shut down cleanly"); }
      finally { clearTimeout(timer); }
    },
  };
}

let chat;
try {
  const initial = await worker("read_studio_settings");
  assert.equal(initial.list_provider_channels.data.channels.length, 0);
  assert.equal(initial.list_studio_models.data.models.length, 0);
  assert.equal(catalogs + completions.length, 0);
  assert.equal(await worker("write_project_profile", {}, false), "studio_models_unavailable");

  // Keep an actual idle Pi open while the independent service edits settings.
  chat = startChat();
  await chat.rpc("get_state");
  const history = await chat.rpc("get_messages");
  const selection = { provider: fixture, modelId: "fixture-one" };
  await worker("save_provider_channel", {
    provider: fixture, baseUrl, createOnly: true, authHeader: true, apiKey: secret,
    api: "openai-completions", models: [{ id: selection.modelId }, { id: "fixture-two" }],
  });
  credentials = [[fixture, secret]];
  await worker("discover_provider_models", { provider: fixture });
  const saved = await worker("save_studio_model", { module: "studio", selection, expectedRevision: initial.list_studio_models.data.revision });
  assert.equal(saved.effective.modelId, selection.modelId);
  assert.equal(catalogs, 1);
  assert.equal(completions.length, 0, "opening and configuring settings must never infer");
  for (const module of ["blog", "browser", "mail", "notes", "tools", "visual-assets"]) {
    const client = await worker("list_studio_models", { module });
    assert.equal(client.effective.modelId, selection.modelId);
    assert.equal(client.selection, null);
    assert.deepEqual(Object.keys(client).sort(), ["effective", "models", "revision", "selection"]);
  }
  const binding = { module: "mail", selection: { ...selection, modelId: "fixture-two" }, expectedRevision: saved.bindings.mail.revision };
  const mail = await worker("save_studio_model", binding);
  assert.equal(mail.effective.modelId, "fixture-two");
  assert.equal(await worker("save_studio_model", binding, false), "module_model_config_changed");
  assert.equal((await worker("get_module_models")).effectiveBrowserModel.modelId, selection.modelId);
  const ask = { module: "mail", requestId: randomUUID(), expectedRevision: mail.revision, prompt: "synthetic local test",
    expectedModelFingerprint: mail.effective.fingerprint };
  assert.equal(await worker("studio_model_request", ask, false), "module_model_confirmation_required");
  assert.equal(completions.length, 0);
  assert.equal((await worker("studio_model_request", { ...ask, confirmed: true })).text, "fixture response");
  assert.deepEqual(completions, [{ model: "fixture-two", first: true, rotated: false }]);

  await chat.reload();
  assert((await chat.rpc("get_available_models")).models.some(model => model.provider === fixture && model.id === selection.modelId));
  await chat.rpc("set_model", selection);
  credentials = [[fixture, replacement]];
  await chat.reload();
  assert.deepEqual(await chat.rpc("get_messages"), history, "settings did not modify existing chat history");
  assert.equal(completions.length, 1);
  await chat.rpc("prompt", { message: "synthetic local check after key change" });
  for (let i = 0; i < 100 && (completions.length !== 2 || (await chat.rpc("get_state")).isStreaming); i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.deepEqual(completions[1], { model: selection.modelId, first: false, rotated: true });
  assert.equal(completions.length, 2);
  assert.equal((await worker("list_studio_models", { module: "mail" })).selection.modelId, "fixture-two");
  const aliases = [{ ...selection, alias:"Draft", kind:"text", primary:true },
    { ...binding.selection, alias:"Review", kind:"text", primary:false }];
  assert.equal(await worker("save_studio_model",{module:"studio",
    directory:{revision:saved.directory.revision,entries:[{...aliases[0],kind:"image"}]}},false),
    "module_model_selection_unavailable");
  const listed = await worker("save_studio_model",{module:"studio", directory:{revision:saved.directory.revision, entries:aliases}});
  for (const module of ["blog","browser","mail","notes","tools","visual-assets"]) {
    const info=await worker("list_studio_models",{module,preferences:true});
    assert.equal(info.resolved.text.alias,module==="mail"?"Review":"Draft");
    assert(!info.bindings && !info.credentials);
  }
  const blogState=await worker("list_studio_models",{module:"blog",preferences:true});
  const preference={revision:blogState.preferences.revision,kind:"text",choice:{mode:"studio",...selection}};
  await worker("save_studio_model",{module:"blog",preferences:preference});
  const renamed=await worker("save_studio_model",{module:"studio",directory:{revision:listed.directory.revision,
    entries:[{...aliases[0],alias:"New name"},aliases[1]]}});
  assert.equal((await worker("list_studio_models",{module:"blog"})).effective.alias,"New name");
  assert.equal(renamed.directory.entries.length,2);
  assert.equal((await worker("list_studio_models",{module:"notes"})).selection,null);
  await worker("set_model_visibility", { ...selection, visible: false });
  const hidden = await worker("list_studio_models", { module: "blog" });
  assert.equal(hidden.effective, null);
  assert(!hidden.models.some(model => model.modelId === selection.modelId));
  assert.equal((await worker("list_studio_models", { module: "mail" })).effective.modelId, "fixture-two");
  credentials = [];
  await chat.reload();
  assert(!(await chat.rpc("get_available_models")).models.some(model => model.provider === fixture));
  assert.equal((await worker("list_studio_models", { module: "mail" })).effective, null);
  assert.equal(completions.length, 2);
  for (const file of await readdir(directory)) {
    if (file.endsWith(".json")) noKeys(await readFile(join(directory, file), "utf8"));
  }
  console.log("Studio models verified: isolated setup, six apps, override, visibility, live chat, key rotation and removal. One local catalog read and two explicit local prompts.");
} finally {
  server.close();
  server.closeAllConnections();
  await chat?.stop();
  if (dirname(await realpath(directory)) === await realpath(scratch)) await rm(directory, { recursive: true });
}
