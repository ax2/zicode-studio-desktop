import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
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

function frozenFixture(name, version, candidate, {
  packagePath = `release/plugin-candidates/${name}-${version}-candidate-${candidate}`,
  ...expected
}) {
  const packageId = `com.zicode.devtools.${name}`;
  const receiptPath = `${catalog}/package-receipts/${packageId}-${version}-verification.json`;
  return Object.freeze({
    name,
    packageId,
    version,
    packagePath,
    commit,
    ...expected,
    override: `ZICODE_DEVTOOLS_${name.toUpperCase().replaceAll("-", "_")}_FIXTURE`,
    acquire: (payload, temporary) =>
      acquire(payload, temporary, `${catalog}-package-bundle/${packagePath}`, receiptPath),
  });
}

export const diagnosticsFixture = frozenFixture("diagnostics", "0.1.4", "02", {
  indexSha256: "3c596ae4ef0fd0a6b1b01f1b7a36978faa2f7579872ff1eb73f80f3f195615a7",
  receiptSha256: "1a3e55cbb84513949b15cf234538f45bf5d030a07f569b24f534fe1398060478",
  receiptBytes: 552_734,
  fileCount: 653,
  logicalBytes: 5_565_367,
});

export const transformsFixture = frozenFixture("transforms", "0.1.1", "01", {
  indexSha256: "4f2c7cc1c3b70ba0ae05344bf0eb83b54d17f8f7e661d4ae808a35da934e25b3",
  receiptSha256: "21e926ca790a40eec3887e6ea4865cfb209672bb00afba4e81f76b44482c2268",
  receiptBytes: 453_868,
  fileCount: 804,
  logicalBytes: 4_421_575,
});

export const traceFixture = frozenFixture("trace", "0.1.1", "01", {
  indexSha256: "2e8b35249384757bc1c809bf971e2feccfc9396211a4efde7ca4f29fda9820c0",
  receiptSha256: "abc8d9a4d895538e7508627f3ba37719569b18992e1276f51634473ed15d6244",
  receiptBytes: 174_143,
  fileCount: 352,
  logicalBytes: 1_428_569,
});

export const jsonObjectFixture = frozenFixture("json-object", "0.1.1", "03", {
  indexSha256: "ea76508d7e0987ae914730bcaeabdf1988570687cc5227be2a30e377635981cc",
  receiptSha256: "757c53ddf8b0e0ef0c4dc2c66d466682fe5920c8bbed7e42d7b0c15c037beb9a",
  receiptBytes: 33_384,
  fileCount: 43,
  logicalBytes: 371_860,
});

export const springActuatorFixture = frozenFixture("spring-actuator", "0.1.1", "02", {
  indexSha256: "89dd2facddf4ead4d234cf902dcdbd1cbf08fde3ffdd9ec3be42b6b68a55d330",
  receiptSha256: "b662d2f028ba70f0327fe19ca17753bc18ea5f54a7d4651c7f762399b0786036",
  receiptBytes: 79_166,
  fileCount: 42,
  logicalBytes: 130_016,
});

export const inspectFixture = frozenFixture("inspect", "0.1.2", "01", {
  indexSha256: "1d3af04bb9e35fa9594a673ff71058e56ffbb94e516f4086dba275472d1678ee",
  receiptSha256: "29afb75e81cea5e7606ad238708b6bef796809eb1df8ee9ab58e66b1b011c202",
  receiptBytes: 113_873,
  fileCount: 616,
  logicalBytes: 2_341_254,
});

const inspectStrictCommit = "e83246331e8c292877987a2f42f687f7a7e76237";
const inspectStrictPath = "tests/fixtures/devtools-inspect-strict-yaml/inspect-0.1.4-candidate-02";
export const inspectStrictFixture = Object.freeze({
  name: "inspect-strict-yaml",
  packageId: "com.zicode.devtools.inspect",
  version: "0.1.4",
  commit: inspectStrictCommit,
  indexSha256: "ad2349420097697c2b4c14fab5c1a0a97eb67382e87fcbf4569fa0d8f57c7d9e",
  receiptSha256: "f2a80333aa6fc2a12296558f40af2b140577a32ef4621df77d3045166dbc5c16",
  receiptBytes: 111_407,
  fileCount: 619,
  logicalBytes: 2_456_328,
  override: "ZICODE_DEVTOOLS_INSPECT_STRICT_YAML_FIXTURE",
  acquire: (payload, temporary) =>
    acquire(payload, temporary, inspectStrictPath, `${inspectStrictPath}-verification.json`, inspectStrictCommit),
});

export const agentAssistFixture = frozenFixture("agent-assist", "0.1.1", "02", {
  packagePath: "release/agent-assist-preview-0.1.1-candidate-02",
  indexSha256: "28cef544d9a46c264763d5c3ac0e447adc224bec989df2ccacacc83462af0f3a",
  receiptSha256: "d106bc09f6c61bab249b2b6e66434dae8ede55cb17656920bb53273349354838",
  receiptBytes: 7_873,
  fileCount: 6,
  logicalBytes: 41_270,
});

const agentAssistViewPath = "tests/fixtures/devtools-view-operation-2026-10-18/agent-assist-preview-0.1.3-candidate-01";
const agentAssistViewCommit = "0117fdffa8604c879cd97a6c1aa146c3bee5288d";
export const agentAssistViewFixture = Object.freeze({
  name: "agent-assist-view",
  packageId: "com.zicode.devtools.agent-assist",
  version: "0.1.3",
  commit: agentAssistViewCommit,
  indexSha256: "9b7e7dee63fbdad60b178d597754c05dfd587a824874ae33282352b3ef010c63",
  receiptSha256: "68f02c569b1df0858374a48a83c0c9f0207317bed233775d833c2e3775e425a8",
  receiptBytes: 3_969,
  fileCount: 13,
  logicalBytes: 79_409,
  override: "ZICODE_DEVTOOLS_AGENT_ASSIST_VIEW_FIXTURE",
  acquire: (payload, temporary) =>
    acquire(payload, temporary, agentAssistViewPath, `${agentAssistViewPath}-verification.json`, agentAssistViewCommit),
});

export const textFixture = frozenFixture("text", "0.4.1", "02", {
  packagePath: "release/text-plugin-0.4.1-candidate-02",
  indexSha256: "7c6b1a226526eb35eb0acc4a0d571652bc29049e9cf5bd8d18267c55a39dde9f",
  receiptSha256: "f9911bcb4a1e56e627b25605d7ee460e1ce32f082e1758928131256723bd8f02",
  receiptBytes: 114_517,
  fileCount: 112,
  logicalBytes: 1_032_175,
});

export const urlTextResourceFixture = frozenFixture("url-text-resource", "0.1.1", "01", {
  indexSha256: "7a2fc4de330654ce4a0a910ea262373f6bffad0719e8574da673edecf60cf353",
  receiptSha256: "5ac954cbb98f82102878b4c799dcbcc7bb02d2ddba08a3867eeea8019b4be10f",
  receiptBytes: 17_931,
  fileCount: 95,
  logicalBytes: 687_946,
});

function cacheRoot(checkout, fixture) {
  return join(checkout, ".cache", `${fixture.name}-fixture`);
}

function restoredRoot(checkout, fixture) {
  return join(checkout, ".cache", `${fixture.name}-run`);
}

export function fixtureRecoveryHint(fixture) {
  return (
    `run node scripts/restore-devtools-${fixture.name}-fixture.mjs ` +
    `.cache/${fixture.name}-fixture .cache/${fixture.name}-run ` +
    `(add --offline for a populated cache), or set ${fixture.override} to an existing restored directory`
  );
}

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

async function acquire(payload, temporary, packagePath, receiptPath, sourceCommit = commit) {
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
  git(checkout, ["fetch", "--depth=1", "--filter=blob:none", "origin", sourceCommit]);
  git(checkout, ["checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  if (git(checkout, ["rev-parse", "HEAD"]) !== sourceCommit) throw Error("fixture_source_mismatch");
  await cp(join(checkout, packagePath), join(payload, "package"), { recursive: true });
  await copyFile(join(checkout, receiptPath), join(payload, "verification.json"));
}

async function publish(target, fixture, prepare) {
  const parent = await realpath(dirname(target));
  const temporary = await mkdtemp(join(parent, ".devtools-fixture-"));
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

export function detachedFixtureFor(entry) {
  return [
    diagnosticsFixture,
    transformsFixture,
    traceFixture,
    jsonObjectFixture,
    springActuatorFixture,
    inspectFixture,
    inspectStrictFixture,
    agentAssistFixture,
    agentAssistViewFixture,
    textFixture,
    urlTextResourceFixture,
  ].find(
    (fixture) =>
      fixture.packageId === entry.packageId &&
      fixture.version === entry.packageVersion &&
      fixture.indexSha256 === entry.directoryIndexSha256,
  );
}

export function selectedFixtureRoot(checkout, fixture, env = process.env) {
  const explicit = env[fixture.override];
  if (explicit) return resolve(checkout, explicit);
  const restored = restoredRoot(checkout, fixture);
  return existsSync(restored) ? restored : join(cacheRoot(checkout, fixture), fixture.indexSha256);
}

export async function resolveDetachedFixture(
  checkout,
  fixture,
  { fetchMissing = false, env = process.env } = {},
) {
  const restored = restoredRoot(checkout, fixture);
  const cache = cacheRoot(checkout, fixture);
  const fixtureHint = fixtureRecoveryHint(fixture);
  let directory = selectedFixtureRoot(checkout, fixture, env);
  if (
    !(await inspect(directory)) &&
    !env[fixture.override] &&
    fetchMissing &&
    env.ZICODE_DEVTOOLS_FIXTURES_OFFLINE !== "1"
  ) {
    try {
      await restoreVerifiedFixture(cache, restored, false, fixture);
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
  await verifiedFixture(directory, fixture);
  return {
    packageDirectory: join(directory, "package"),
    verificationFile: join(directory, "verification.json"),
  };
}

export async function runFixtureCli(fixture, args = process.argv.slice(2)) {
  try {
    const [cache, destination, offline, ...rest] = args;
    if (!cache || !destination || rest.length || (offline !== undefined && offline !== "--offline"))
      throw Error(
        `usage: restore-devtools-${fixture.name}-fixture <cache> <new-output-directory> [--offline]`,
      );
    console.log(
      JSON.stringify(
        await restoreVerifiedFixture(cache, destination, offline === "--offline", fixture),
      ),
    );
  } catch (error) {
    console.error(JSON.stringify({ restored: false, code: error.code ?? error.message }));
    process.exitCode = 1;
  }
}
