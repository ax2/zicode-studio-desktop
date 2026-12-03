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
import { fileURLToPath } from "node:url";
import { verifyDevtoolsPackage } from "./verify-devtools-package.mjs";

const origin = "https://github.com/ax2/zicode-studio-desktop.git";
const commit = "01b44da4fd8432a43d78f73cf5c022f3c7c56b60";
const catalog = "tests/fixtures/devtools-catalog-2026-10-18-9c17b7b91e84f1c7";
const packagePath = `${catalog}-package-bundle/release/plugin-candidates/diagnostics-0.1.4-candidate-02`;
const receiptPath = `${catalog}/package-receipts/com.zicode.devtools.diagnostics-0.1.4-verification.json`;
const indexSha256 = "3c596ae4ef0fd0a6b1b01f1b7a36978faa2f7579872ff1eb73f80f3f195615a7";
const receiptSha256 = "1a3e55cbb84513949b15cf234538f45bf5d030a07f569b24f534fe1398060478";
const fixtureHint =
  "run node scripts/restore-devtools-diagnostics-fixture.mjs " +
  ".cache/diagnostics-fixture .cache/diagnostics-run (add --offline for a populated cache), " +
  "or set ZICODE_DEVTOOLS_DIAGNOSTICS_FIXTURE to an existing restored directory";
const diagnostics = {
  commit,
  indexSha256,
  receiptSha256,
  receiptBytes: 552_734,
  fileCount: 653,
  logicalBytes: 5_565_367,
  acquire,
};

async function inspect(path) {
  return lstat(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

async function requireMissing(path) {
  if (await inspect(path)) throw Error("fixture_output_exists");
}

async function verifiedFixture(directory, fixture) {
  const directoryStat = await inspect(directory);
  if (!directoryStat) throw Error("fixture_cache_missing");
  if (!directoryStat.isDirectory()) throw Error("fixture_cache_invalid");
  const packageDirectory = join(directory, "package");
  const receipt = join(directory, "verification.json");
  const receiptStat = await inspect(receipt);
  const packageStat = await inspect(packageDirectory);
  if (!receiptStat || !packageStat) throw Error("fixture_cache_incomplete");
  if (!packageStat.isDirectory()) throw Error("fixture_cache_invalid");
  if (!receiptStat.isFile() || receiptStat.size !== fixture.receiptBytes)
    throw Error("fixture_receipt_invalid");
  if (
    createHash("sha256")
      .update(await readFile(receipt))
      .digest("hex") !== fixture.receiptSha256
  )
    throw Error("fixture_receipt_digest_mismatch");
  const result = await verifyDevtoolsPackage(packageDirectory, receipt);
  if (
    result.indexSha256 !== fixture.receiptSha256 ||
    result.directoryIndex.status !== "matched" ||
    result.directoryIndex.sha256 !== fixture.indexSha256 ||
    result.fileCount !== fixture.fileCount ||
    result.logicalBytes !== fixture.logicalBytes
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

async function publish(target, fixture, prepare) {
  const parent = await realpath(dirname(target));
  const temporary = await mkdtemp(join(parent, ".diagnostics-fixture-"));
  try {
    const staged = join(temporary, "payload");
    await mkdir(staged);
    await prepare(staged, temporary);
    const inventory = await verifiedFixture(staged, fixture);
    await requireMissing(target);
    await rename(staged, target);
    return inventory;
  } finally {
    // Only this invocation's private staging directory is removed.
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function restoreVerifiedFixture(cache, destination, offline, fixture) {
  const cacheRoot = resolve(cache);
  const output = resolve(destination);
  const overlaps = (root, path) => {
    const offset = relative(root, path);
    return !isAbsolute(offset) && offset !== ".." && !offset.startsWith(`..${sep}`);
  };
  if (overlaps(cacheRoot, output) || overlaps(output, cacheRoot))
    throw Error("fixture_paths_overlap");
  await requireMissing(output);
  const location = join(cacheRoot, fixture.indexSha256);
  if (!(await inspect(location))) {
    if (offline) throw Error("fixture_cache_missing");
    await mkdir(dirname(location), { recursive: true });
    try {
      await publish(location, fixture, fixture.acquire);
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
  await verifiedFixture(location, fixture);
  const inventory = await publish(output, fixture, async (staged) => {
    await cp(join(location, "package"), join(staged, "package"), { recursive: true });
    await copyFile(join(location, "verification.json"), join(staged, "verification.json"));
  });
  return {
    commit: fixture.commit,
    indexSha256: fixture.indexSha256,
    receiptSha256: fixture.receiptSha256,
    ...inventory,
    package: join(output, "package"),
  };
}

export function isDetachedDiagnosticsFixture(entry) {
  return (
    entry.packageId === "com.zicode.devtools.diagnostics" &&
    entry.packageVersion === "0.1.4" &&
    entry.directoryIndexSha256 === indexSha256
  );
}

export async function resolveDiagnosticsFixture(
  checkout,
  { fetchMissing = false, env = process.env } = {},
) {
  const explicit = env.ZICODE_DEVTOOLS_DIAGNOSTICS_FIXTURE;
  const restored = join(checkout, ".cache", "diagnostics-run");
  const cache = join(checkout, ".cache", "diagnostics-fixture");
  const cached = join(cache, indexSha256);
  let directory = explicit
    ? resolve(checkout, explicit)
    : (await inspect(restored))
      ? restored
      : cached;
  if (
    !(await inspect(directory)) &&
    !explicit &&
    fetchMissing &&
    env.ZICODE_DEVTOOLS_FIXTURES_OFFLINE !== "1"
  ) {
    try {
      await restoreVerifiedFixture(cache, restored, false, diagnostics);
    } catch (error) {
      if (error.message.startsWith("fixture_git_"))
        throw Error(`${error.message}: ${fixtureHint}`, { cause: error });
      if (error.message !== "fixture_output_exists") throw error;
    }
    directory = restored;
  }
  if (!(await inspect(directory))) {
    throw Error(`fixture_cache_missing: ${fixtureHint}`);
  }
  await verifiedFixture(directory, diagnostics);
  return {
    packageDirectory: join(directory, "package"),
    verificationFile: join(directory, "verification.json"),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [cache, destination, offline, ...rest] = process.argv.slice(2);
    if (!cache || !destination || rest.length || (offline !== undefined && offline !== "--offline"))
      throw Error(
        "usage: restore-devtools-diagnostics-fixture <cache> <new-output-directory> [--offline]",
      );
    console.log(
      JSON.stringify(
        await restoreVerifiedFixture(cache, destination, offline === "--offline", diagnostics),
      ),
    );
  } catch (error) {
    console.error(JSON.stringify({ restored: false, code: error.code ?? error.message }));
    process.exitCode = 1;
  }
}
