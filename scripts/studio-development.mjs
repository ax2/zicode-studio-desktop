// Assemble only Git objects from the seven fixed upstreams. Never execute a
// child's setup/pack scripts or read a developer's checkout contents.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { unzipSync } from "fflate";
import { appNames, sourceApp } from "./studio-app.mjs";
import { decode, hash, install, validatePin } from "./studio-sdk.mjs";
import { checkDispatch, commit, desktop, manifest, repo, upstreams, validateManifest } from "./studio-development-contract.mjs";
import { comparePreview } from "./studio-ui-source.mjs";

assert.deepEqual(upstreams, ["sdk", ...appNames]);
for (const name of appNames) assert.equal(repo(name), sourceApp(name).repo);
const lock = name => "studio-" + name + ".lock.json";
const json = x => JSON.stringify(x, null, 2) + "\n";
const read = path => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
const git = (cwd, ...args) => execFileSync("git", args, {
  cwd, timeout: 120000, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
  env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
});
const rev = (dir, ref) => git(dir, "rev-parse", "--verify", ref + "^{commit}").toString().trim();

export function developmentConfig(version) {
  return {
    productName: "ZiCode Studio Dev",
    identifier: "com.zicode.studio.desktop.development",
    mainBinaryName: "zicode-studio-dev",
    version,
    bundle: {
      createUpdaterArtifacts: false,
      windows: { nsis: { languages: ["English", "SimpChinese"] } },
    },
    plugins: { updater: { endpoints: [] } },
  };
}

export function developmentPage(page) {
  const title = "<title>ZiCode Studio Desktop</title>";
  const marker = '<meta name="studio-release-channel" content="stable" />';
  assert.equal(page.split(title).length, 2);
  assert.equal(page.split(marker).length, 2);
  return page.replace(title, "<title>ZiCode Studio Dev</title>")
    .replace(marker, marker.replace("stable", "development"));
}

function readTree(dir, revision) {
  assert.match(revision, commit);
  const tree = git(dir, "ls-tree", "-r", "-z", revision).toString().split("\0").filter(Boolean);
  assert(tree.every(row => /^100(755|644) blob [a-f0-9]{40}\t/.test(row)), "Unexpected link or submodule");
  const archive = unzipSync(git(dir, "archive", "--format=zip", revision));
  const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return new Map(Object.entries(archive)
    .filter(([k]) => !k.endsWith("/") && /^(?:index\.html|package\.json|studio-sdk\.lock\.json|standalone\/ui\/.*\.(?:html|css|[jt]sx?)$|core\/|shared\/|src\/|dev\/.*\.[jt]sx?$|public\/native\/browser\/|public\/locales\/zh-CN\/browser\.js|src-tauri\/src\/browser\/|[^/]+\.(css|js)|native\/)/.test(k))
    .map(([k, v]) => [k, decode.decode(v).replaceAll("\r\n", "\n")]));
}

export function snapshot(name, dir, revision) {
  assert(upstreams.includes(name));
  const tree = readTree(dir, revision);
  const pkg = JSON.parse(tree.get("package.json"));
  assert.equal(pkg.name, name === "tools" ? "@zicode/tools" : "@zicode/studio-" + name);
  const version = pkg.version;
  let meta, paths, source;
  if (name === "sdk") {
    const { name: id, studioContract: contract, peerDependencies } = pkg;
    meta = { format: 1, id, version, contract, revision };
    paths = [...tree.keys()].filter(path => /^(core|shared)\//.test(path));
    assert(!tree.has("core/package.json") && paths.every(p => !p.includes(".test.")));
    paths.push("core/package.json");
    tree.set("core/package.json", json({ name: id, version, studioContract: contract, private: true, exports: "./index.ts", peerDependencies }));
    source = path => tree.get(path);
  } else {
    const app = sourceApp(name);
    const sdk = validatePin(JSON.parse(tree.get("studio-sdk.lock.json"))).contract;
    meta = { format: 1, id: "com.zicode." + name, version, sdk, revision };
    const dir = name === "browser" ? "public/native/browser/" : "src/";
    paths = [...app.fixed.keys(), ...[...tree.keys()].filter(k => k.startsWith(dir)).map(k => "src/" + k.slice(dir.length))];
    source = key => tree.get(name === "browser" ? app.destination(key) : key);
  }
  const files = Object.fromEntries(paths.sort().map(key => [key, source(key)]));
  const bytes = Buffer.from(JSON.stringify({ ...meta, files }) + "\n");
  const pin = { ...meta, sha256: hash(bytes) };
  if (name === "sdk") decode(pin, bytes);
  else {
    sourceApp(name).decode(bytes, pin.sha256);
    comparePreview(name, files, key => tree.get(key));
  }
  return { name, pin, bytes };
}


function collect(localRoot) {
  const repos = localRoot || mkdtempSync(join(process.env.RUNNER_TEMP, "studio-upstreams-"));
  return upstreams.map(name => {
    const slug = repo(name);
    const dir = join(repos, slug.split("/")[1]);
    if (!localRoot) {
      mkdirSync(dir);
      git(dir, "init", "--quiet", "--bare");
      git(dir, "fetch", "--quiet", "--no-tags", "--depth=1", "https://github.com/" + slug + ".git", "refs/heads/main");
    }
    const revision = rev(dir, localRoot ? "refs/remotes/origin/main" : "FETCH_HEAD");
    const result = snapshot(name, dir, revision);
    console.log(slug, revision, result.pin.sha256);
    return result;
  });
}

export function assemble(snapshots) {
  // Only an isolated CI checkout may replace the tracked pins. Require a clean
  // baseline and verify every object before changing the first file.
  checkDispatch(process.env, rev(".", "HEAD"));
  assert.equal(git(".", "status", "--porcelain", "--untracked-files=no").length, 0, "Expected a clean checkout");
  assert.deepEqual(snapshots.map(entry => entry.name), upstreams);
  for (const { name, pin, bytes } of snapshots) {
    if (name === "sdk") decode(pin, bytes);
    else {
      const { files, ...meta } = sourceApp(name).decode(bytes, pin.sha256);
      assert.deepEqual({ ...meta, sha256: pin.sha256 }, pin);
    }
    const cache = ".cache/studio-" + (name === "sdk" ? "sdk" : "apps");
    mkdirSync(cache, { recursive: true });
    const file = join(cache, pin.sha256 + ".json");
    if (!existsSync(file)) writeFileSync(file, bytes, { flag: "wx" });
    assert(readFileSync(file).equals(bytes), "Cache mismatch");
  }
  for (const { name, pin } of snapshots) writeFileSync(lock(name), json(pin));
  install(process.cwd(), "restore");
  for (const name of appNames) sourceApp(name).main(["restore"]);
}


if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [mode, path, overlay] = process.argv.slice(2);
  if (mode === "preview") {
    assert(path, "Provide a directory containing the seven local Git repositories");
    collect(resolve(path));
  } else {
    const env = process.env;
    const head = rev(".", "HEAD");
    checkDispatch(env, head);
    const base = read("src-tauri/tauri.conf.json").version;
    if (mode === "freeze") {
      const remote = git(".", "ls-remote", "--exit-code", "https://github.com/" + desktop + ".git", "refs/heads/stable");
      assert.equal(remote.toString().split("\t")[0], head, "stable advanced since dispatch");
      const snapshots = collect();
      const doc = manifest(head, snapshots, Number(env.GITHUB_RUN_NUMBER), Number(env.GITHUB_RUN_ATTEMPT), base);
      validateManifest(doc, env, head, base);
      assemble(snapshots);
      writeFileSync(path, json(doc), { flag: "wx" });
    } else {
      assert(mode === "configure" || mode === "verify");
      const doc = read(path);
      validateManifest(doc, env, head, base);
      for (const [i, name] of upstreams.entries()) {
        const { repository, branch, ...pin } = doc.sources[i];
        assert.deepEqual(read(lock(name)), pin);
      }
      install(process.cwd(), "verify");
      for (const name of appNames) sourceApp(name).verify();
      const config = developmentConfig(doc.version);
      const html = "public/index.html";
      const page = developmentPage(git(".", "show", "HEAD:" + html).toString());
      if (mode === "configure") {
        writeFileSync(overlay, json(config), { flag: "wx" });
        writeFileSync(html, page);
      } else {
        assert.deepEqual(read(overlay), config);
        assert.equal(readFileSync(html, "utf8").replaceAll("\r\n", "\n"), page.replaceAll("\r\n", "\n"));
      }
    }
  }
}
