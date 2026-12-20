// Run with Bun from the repository after building browser-engine-probe (Windows debug).
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

if (
  process.platform !== "win32" ||
  Object.keys(process.env).some((key) => /^WEBVIEW2_/i.test(key))
) {
  throw new Error("Use Windows without WebView2 environment overrides");
}
const parent = resolve(".cache/task-scratch/browser-p0");
await mkdir(parent, { recursive: true });
const owner = await realpath(parent);
const root = await mkdtemp(join(owner, "native-extension-"));
await writeFile(join(root, "owner.txt"), "browser-p0-native-acceptance");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const page = new URL(request.url).pathname;
    if (page !== "/a" && page !== "/b") return new Response(null, { status: 404 });
    return new Response(
      `<title>Browser fixture ${page.slice(1).toUpperCase()}</title><body>Fixture</body>`,
      {
        headers: { "Content-Type": "text/html", "Cache-Control": "no-store" },
      },
    );
  },
});
async function run(phase) {
  const start = performance.now();
  const child = Bun.spawn(
    [
      resolve("target/debug/browser-engine-probe.exe"),
      root,
      `http://127.0.0.1:${server.port}`,
      phase,
    ],
    {
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const timer = setTimeout(() => child.kill(), 45000);
  const code = await child.exited.finally(() => clearTimeout(timer));
  const report = JSON.parse(await readFile(join(root, `report-${phase}.json`), "utf8"));
  const elapsedMs = Math.round(performance.now() - start);
  console.log({ root, code, elapsedMs, report });
  if (code !== 0 || report.status !== "passed" || report.phase !== phase)
    throw new Error("Native extension stage failed");
  return { ...report, code, elapsedMs };
}
try {
  const first = await run("extension");
  if (
    first.workerReply !== true ||
    first.nativeBridgesDisabled !== true ||
    first.peerIsolated !== true ||
    first.disabled !== true ||
    first.matched !== true ||
    first.nonMatching !== true
  )
    throw new Error("Missing installation evidence");
  await Bun.sleep(1500);
  const resumed = await run("extension-resume");
  if (
    resumed.workerReply !== true ||
    resumed.disabledAfterRestart !== true ||
    resumed.removed !== true ||
    resumed.storage !== "saved"
  )
    throw new Error("Missing restart evidence");
  await Bun.sleep(1500);
  const removed = await run("extension-removed");
  const report = [first, resumed, removed];
  if (
    removed.absentAfterRestart !== true ||
    report.some(
      (stage) =>
        !Number.isInteger(stage.browserPid) || stage.browserPid <= 0 || stage.id !== first.id,
    ) ||
    new Set(report.map((stage) => stage.browserPid)).size !== 3
  )
    throw new Error("Inconsistent extension or browser identity");
  // Keep the receipt, discard only the disposable profile created by this successful run.
  if (dirname(root) !== owner || (await realpath(root)) !== root)
    throw new Error("Probe root changed");
  await writeFile(`${root}.json`, JSON.stringify(report), { flag: "wx" });
  // The WebView2 subprocesses can release their profile files after the UI process exits.
  for (let attempt = 0; ; attempt++) {
    await Bun.sleep(500);
    if ((await realpath(root)) !== root) throw new Error("Probe root changed");
    try {
      await rm(root, { recursive: true });
      break;
    } catch (error) {
      if (attempt >= 19 || !["EBUSY", "ENOTEMPTY", "EPERM"].includes(error.code)) throw error;
    }
  }
  console.log("Temporary profiles removed");
} finally {
  server.stop(true);
}
