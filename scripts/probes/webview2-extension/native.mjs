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
try {
  const start = performance.now();
  const child = Bun.spawn(
    [
      resolve("target/debug/browser-engine-probe.exe"),
      root,
      `http://127.0.0.1:${server.port}`,
      "extension",
    ],
    {
      stdout: "ignore",
      stderr: "inherit",
    },
  );
  const timer = setTimeout(() => child.kill(), 45000);
  const code = await child.exited.finally(() => clearTimeout(timer));
  const report = JSON.parse(await readFile(join(root, "report-extension.json"), "utf8"));
  console.log({ root, code, elapsedMs: Math.round(performance.now() - start), report });
  if (
    code !== 0 ||
    report.status !== "passed" ||
    report.nativeBridgesDisabled !== true ||
    report.peerIsolated !== true ||
    report.disabled !== true ||
    report.removed !== true ||
    report.storage !== "saved" ||
    report.matched !== true ||
    report.nonMatching !== true
  )
    throw new Error("Native extension acceptance failed");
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
