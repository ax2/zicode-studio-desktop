// Desktop transport only. The SDK and each application still decode their own locked bytes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash, limit as sdkLimit, stable } from "./studio-sdk.mjs";

// The trusted release CLI dynamically imports this downloader during sync.
// Importing it back would leave its top-level await unresolved.
const components = new Set(["blog", "browser", "mail", "notes", "tools", "visual-assets", "sdk"]);

// DNS, connect, incomplete transfer, timeout, empty response and interrupted IO.
// Never retry an HTTP rejection, certificate error, oversized response or bad digest via another route.
const transportErrors = new Set([6, 7, 18, 28, 52, 55, 56, 92]);

function request(url, limit, accept) {
  return execFileSync(process.platform === "win32" ? "curl.exe" : "curl", [
    "-q", "--fail", "--silent", "--location", "--proto", "=https", "--proto-redir", "=https",
    "--connect-timeout", "15", "--max-time", "90", "--retry", "2", "--retry-max-time", "15",
    "--max-filesize", String(limit), "-H", "Accept: " + accept, url,
  ], { maxBuffer: limit, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}

export function downloadPinnedSource(name, pin, get = request) {
  assert(components.has(name) && stable(pin?.version) &&
    pin.id === (name === "sdk" ? "@zicode/studio-sdk" : "com.zicode." + name) &&
    typeof pin.sha256 === "string" && /^[0-9a-f]{64}$/.test(pin.sha256), "Invalid pinned Studio source");
  const repo = "ax2/" + (name === "tools" ? "zicode-tools" : "zicode-studio-" + name);
  const tag = "v" + pin.version;
  const file = "studio-" + name + ".json";
  const label = repo + " " + tag + " " + file;
  const limit = name === "sdk" ? sdkLimit : 8 * 1024 * 1024;
  const direct = "https://github.com/" + repo + "/releases/download/" + tag + "/" + file;
  const api = "https://api.github.com/repos/" + repo + "/releases/";
  const binary = "application/octet-stream";

  let bytes;
  try {
    bytes = get(direct, limit, binary);
  } catch (error) {
    const code = error.status ?? error.code ?? "unknown";
    const reason = label + ": direct download failed (curl " + code + ")";
    if (!transportErrors.has(code)) throw Error(reason);
    console.warn(reason + ". Checking the pinned GitHub Release asset.");
    let release;
    try {
      release = JSON.parse(get(api + "tags/" + tag, 1024 * 1024, "application/vnd.github+json"));
    } catch {
      throw Error(reason + ". Cannot read release metadata from the GitHub API");
    }
    const matches = Array.isArray(release?.assets) ? release.assets.filter(a => a?.name === file) : [];
    const [asset] = matches;
    assert(release?.tag_name === tag && release.draft === false && release.prerelease === false &&
      matches.length === 1 && asset.state === "uploaded" && Number.isSafeInteger(asset.id) && asset.id > 0 &&
      asset.url === api + "assets/" + asset.id && asset.browser_download_url === direct &&
      Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size < limit &&
      asset.digest === "sha256:" + pin.sha256, label + ": release metadata does not match the lock");
    try {
      bytes = get(api + "assets/" + asset.id, asset.size, binary);
    } catch {
      throw Error(reason + ". Cannot download the pinned asset from the GitHub API");
    }
    assert(bytes.length === asset.size, label + ": unexpected API asset size");
  }
  assert(bytes.length > 0 && bytes.length < limit && hash(bytes) === pin.sha256, label + ": source digest mismatch");
  return bytes;
}
