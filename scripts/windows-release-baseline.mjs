import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const releaseRepository = JSON.parse(readFileSync(new URL("./release-repository.json", import.meta.url))).repository;
export const exactSha = value => typeof value === "string" && /^(?!0{40}$)[0-9a-f]{40}$/.test(value);
export const stableTag = value =>
  typeof value === "string" && /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value);

const versionParts = tag => tag.slice(1).split(".").map(BigInt);
function compareTags(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const difference = a.findIndex((part, index) => part !== b[index]);
  return difference === -1 ? 0 : a[difference] < b[difference] ? -1 : 1;
}

function publicationState(release) {
  if (release.author?.login !== "github-actions[bot]" || typeof release.body !== "string") return null;
  const marker = release.body.match(
    /\n\n<!-- studio-release-v1:[0-9a-f]{64}:([0-9a-f]{64}):(pending|complete):(\d+) -->$/,
  );
  if (!marker) return null;
  if (marker[2] === "pending" && (marker[3] === "0" || Number(marker[3]) === release.id)) return "pending";
  const hash = createHash("sha256").update(release.body.slice(0, marker.index)).digest("hex");
  return marker[2] === "complete" && Number(marker[3]) === release.id && hash === marker[1]
    ? "complete" : null;
}

async function publicJson(path) {
  // Deliberately unauthenticated: only metadata actually visible to the public qualifies.
  const response = await fetch(`https://api.github.com/repos/${releaseRepository}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "studio-release-observer",
    },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error(`GitHub HTTP ${response.status}`);
  return response.json();
}

export async function resolveWindowsReleaseBaseline(targetTag, get = publicJson) {
  if (!stableTag(targetTag)) return { reason: "unsupported-target-version" };
  const candidates = new Map();
  let completeListing = false;
  try {
    // GitHub's page ordering is not SemVer ordering. Never decide from a partial listing.
    for (let page = 1; page <= 5; page++) {
      const batch = await get(`/releases?per_page=100&page=${page}`);
      if (!Array.isArray(batch) || batch.length > 100) return { reason: "invalid-release-list" };
      for (const release of batch) {
        if (!release || typeof release.tag_name !== "string") return { reason: "invalid-release-list" };
        const tag = release.tag_name;
        if (!stableTag(tag) || compareTags(tag, targetTag) >= 0 || release.draft === true || release.prerelease === true) continue;
        if (release.draft !== false || release.prerelease !== false || candidates.has(tag))
          return { reason: "invalid-release-list" };
        candidates.set(tag, release);
      }
      if (batch.length < 100) {
        completeListing = true;
        break;
      }
    }
  } catch {
    return { reason: "public-release-list-unavailable" };
  }
  if (!completeListing) return { reason: "incomplete-release-list" };

  for (const tag of [...candidates.keys()].sort((a, b) => compareTags(b, a))) {
    const release = candidates.get(tag);
    const state = publicationState(release);
    if (state === "pending") continue;
    if (!Array.isArray(release.assets)) return { reason: "invalid-release-list" };
    const installers = release.assets.filter(asset => asset?.name === `ZiCode.Studio.Desktop_${tag.slice(1)}_x64-setup.exe`);
    if (installers.length === 0) continue;
    const [installer] = installers;
    if (state !== "complete" || !Number.isSafeInteger(release.id) || release.id <= 0 ||
        typeof release.published_at !== "string" || !Number.isFinite(Date.parse(release.published_at)) ||
        !exactSha(release.target_commitish) || installers.length !== 1 || installer.state !== "uploaded" ||
        !Number.isSafeInteger(installer.size) || installer.size <= 0 ||
        typeof installer.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(installer.digest)) {
      return { reason: "unverified-windows-release", tag };
    }

    const ref = `refs/tags/${tag}`;
    let reference;
    try {
      reference = await get(`/git/ref/tags/${tag}`);
    } catch {
      return { reason: "public-tag-ref-unavailable", tag };
    }
    const object = reference?.object;
    if (reference?.ref !== ref || !exactSha(object?.sha) || !["commit", "tag"].includes(object.type) ||
        (object.type === "commit" && object.sha !== release.target_commitish)) {
      return { reason: "unverified-public-tag-ref", tag };
    }
    return {
      baseline: {
        tag,
        ref,
        refSha: object.sha,
        commit: release.target_commitish,
        releaseId: release.id,
        installerDigest: installer.digest,
      },
    };
  }
  return { reason: "no-previous-stable-windows-release" };
}
