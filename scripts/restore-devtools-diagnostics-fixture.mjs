import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { verifyDevtoolsPackage } from "./verify-devtools-package.mjs";

const origin = "https://github.com/ax2/zicode-studio-desktop.git";
const commit = "01b44da4fd8432a43d78f73cf5c022f3c7c56b60";
const catalog = "tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7";
const packagePath = `${catalog}-package-bundle/release/plugin-candidates/diagnostics-0.1.4-candidate-02`;
const receiptPath = `${catalog}/package-receipts/com.zicode.devtools.diagnostics-0.1.4-verification.json`;
const indexSha256 = "3c596ae4ef0fd0a6b1b01f1b7a36978faa2f7579872ff1eb73f80f3f195615a7";
const receiptSha256 = "1a3e55cbb84513949b15cf234538f45bf5d030a07f569b24f534fe1398060478";

async function inspect(path) {
  return lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

async function requireMissing(path) {
  if (await inspect(path)) throw Error("fixture_output_exists");
}

async function verifiedFixture(directory) {
  const directoryStat = await inspect(directory);
  if (!directoryStat) throw Error("fixture_cache_missing");
  if (!directoryStat.isDirectory()) throw Error("fixture_cache_invalid");
  const packageDirectory = join(directory, "package");
  const receipt = join(directory, "verification.json");
  const receiptStat = await inspect(receipt);
  const packageStat = await inspect(packageDirectory);
  if (!receiptStat || !packageStat) throw Error("fixture_cache_incomplete");
  if (!packageStat.isDirectory()) throw Error("fixture_cache_invalid");
  if (!receiptStat.isFile() || receiptStat.size !== 552_734) throw Error("fixture_receipt_invalid");
  if (
    createHash("sha256")
      .update(await readFile(receipt))
      .digest("hex") !== receiptSha256
  )
    throw Error("fixture_receipt_digest_mismatch");
  const result = await verifyDevtoolsPackage(packageDirectory, receipt);
  if (
    result.indexSha256 !== receiptSha256 ||
    result.directoryIndex.status !== "matched" ||
    result.directoryIndex.sha256 !== indexSha256 ||
    result.fileCount !== 653 ||
    result.logicalBytes !== 5_565_367
  )
    throw Error("fixture_inventory_mismatch");
  return { fileCount: result.fileCount, logicalBytes: result.logicalBytes };
}

function git(directory, args, input) {
  const result = spawnSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    input,
    windowsHide: true,
    timeout: 90_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (result.status !== 0) throw Error(`fixture_git_${args[0]}_failed`);
  return result.stdout.trim();
}

async function acquire(payload, temporary) {
  const checkout = join(temporary, "source");
  await mkdir(checkout);
  git(checkout, ["init", "--quiet", "--template="]);
  git(checkout, ["config", "core.longpaths", "true"]);
  git(checkout, ["remote", "add", "origin", origin]);
  git(checkout, ["config", "remote.origin.promisor", "true"]);
  git(checkout, ["config", "remote.origin.partialclonefilter", "blob:none"]);
  git(checkout, ["sparse-checkout", "init", "--no-cone"]);
  git(
    checkout,
    ["sparse-checkout", "set", "--no-cone", "--stdin"],
    `/.gitattributes\n/${receiptPath}\n/${packagePath}/\n`,
  );
  git(checkout, ["fetch", "--depth=1", "--filter=blob:none", "origin", commit]);
  git(checkout, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  if (git(checkout, ["rev-parse", "HEAD"]) !== commit) throw Error("fixture_source_mismatch");
  await cp(join(checkout, packagePath), join(payload, "package"), { recursive: true });
  await copyFile(join(checkout, receiptPath), join(payload, "verification.json"));
}

async function publish(target, prepare) {
  const parent = await realpath(dirname(target));
  const temporary = await mkdtemp(join(parent, ".diagnostics-fixture-"));
  try {
    const staged = join(temporary, "payload");
    await mkdir(staged);
    await prepare(staged, temporary);
    const inventory = await verifiedFixture(staged);
    await requireMissing(target);
    await rename(staged, target);
    return inventory;
  } finally {
    // Only this invocation's private staging directory is removed.
    await rm(temporary, { recursive: true, force: true });
  }
}

async function restore(cache, destination, offline) {
  const cacheRoot = resolve(cache);
  const output = resolve(destination);
  const overlaps = (root, path) => {
    const offset = relative(root, path);
    return !isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`);
  };
  if (overlaps(cacheRoot, output) || overlaps(output, cacheRoot))
    throw Error("fixture_paths_overlap");
  await requireMissing(output);
  const location = join(cacheRoot, indexSha256);
  if (!(await inspect(location))) {
    if (offline) throw Error("fixture_cache_missing");
    await mkdir(dirname(location), { recursive: true });
    try {
      await publish(location, acquire);
    } catch (error) {
      // Another invocation can publish the same immutable version first.
      if (
        !["fixture_output_exists", "EEXIST", "ENOTEMPTY", "EPERM"].includes(
          error.code ?? error.message,
        ) ||
        !(await inspect(location))
      )
        throw error;
    }
  }
  await verifiedFixture(location);
  const inventory = await publish(output, async (staged) => {
    await cp(join(location, "package"), join(staged, "package"), { recursive: true });
    await copyFile(join(location, "verification.json"), join(staged, "verification.json"));
  });
  return { commit, indexSha256, receiptSha256, ...inventory, package: join(output, "package") };
}

try {
  const [cache, destination, offline, ...rest] = process.argv.slice(2);
  if (!cache || !destination || rest.length || (offline !== undefined && offline !== "--offline"))
    throw Error(
      "usage: restore-devtools-diagnostics-fixture <cache> <new-output-directory> [--offline]",
    );
  console.log(JSON.stringify(await restore(cache, destination, offline === "--offline")));
} catch (error) {
  console.error(JSON.stringify({ restored: false, code: error.code ?? error.message }));
  process.exitCode = 1;
}
