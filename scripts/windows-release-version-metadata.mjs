import { parseWithoutDuplicateKeys } from "./strict-json-keys.mjs";

const stableVersion = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const jsonVersion = /^( {2}"version": ")([0-9.]+)"(?=,?\r?$)/gm;
const cargoVersion =
  /^(\[package\]\r?\nname = "zicode-studio-desktop"\r?\nversion = ")([0-9.]+)"(?=\r?\n|$)/;
const cargoLockVersion =
  /^(\[\[package\]\]\r?\nname = "zicode-studio-desktop"\r?\nversion = ")([0-9.]+)"(?=\r?\ndependencies = \[\r?\n(?: "[^"\r\n]+",\r?\n)+\](?:\r?\n)*$)/;

const versionPaths = new Map([
  ["package.json", jsonVersion],
  ["src-tauri/Cargo.toml", cargoVersion],
  ["src-tauri/Cargo.lock", cargoLockVersion],
  ["src-tauri/tauri.conf.json", jsonVersion],
]);

function maskVersion(text, pattern) {
  if (text === null) return null;
  let match;
  let offset = 0;
  if (pattern === jsonVersion) {
    const fields = [...text.matchAll(pattern)];
    if (fields.length !== 1) return null;
    [match] = fields;
    try {
      if (parseWithoutDuplicateKeys(text)?.version !== match[2]) return null;
    } catch {
      return null;
    }
  } else if (pattern === cargoLockVersion) {
    // Cargo's generated lockfile has no multiline strings. Only accept the
    // workspace crate's unique, source-less package record.
    if (text.includes('"""') || text.includes("'''")) return null;
    const records = text.split(/(?=^\[\[package\]\]\r?$)/m);
    const appRecords = records.filter((record) =>
      /^\[\[package\]\]\r?\nname = "zicode-studio-desktop"\r?\n/.test(record),
    );
    if (appRecords.length !== 1) return null;
    match = pattern.exec(appRecords[0]);
    offset = text.indexOf(appRecords[0]);
  } else {
    match = pattern.exec(text);
  }
  if (!match || !stableVersion.test(match[2])) return null;

  const start = offset + match.index + match[1].length;
  return {
    version: match[2],
    prefix: text.slice(0, start),
    suffix: text.slice(start + match[2].length),
  };
}

// Accept only the synchronized stable-release edit used by the four manifests.
// Keep the exact text on both sides of each version so other edits stay visible.
export function verifiedReleaseVersionPaths(changes, readBlob, { windowsVersionBounds = false } = {}) {
  const entries = changes.filter(({ path }) => versionPaths.has(path));
  if (entries.length !== versionPaths.size) return [];

  const versions = new Set();
  for (const { path, status, regular, modeChanged, oldBlob, newBlob } of entries) {
    if (status !== "M" || !regular || modeChanged) return [];
    const pattern = versionPaths.get(path);
    const before = maskVersion(readBlob(oldBlob), pattern);
    const after = maskVersion(readBlob(newBlob), pattern);
    if (
      !before ||
      !after ||
      before.version === after.version ||
      before.prefix !== after.prefix ||
      before.suffix !== after.suffix
    ) {
      return [];
    }
    if (windowsVersionBounds && [before.version, after.version].some(version =>
      version.split(".").some(part => Number(part) > 65535))) return [];
    versions.add(`${before.version} → ${after.version}`);
  }
  return versions.size === 1 ? entries.map(({ path }) => path) : [];
}
