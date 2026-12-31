// Keep the generated SDK installer untouched. It owns lock, cache and local-change checks.
import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { downloadPinnedSource } from "./studio-pinned-source.mjs";
import { install } from "./studio-sdk.mjs";

export function restoreSdk(root, archive, download = downloadPinnedSource) {
  return install(root, "restore", pin => archive ? readFileSync(archive) : download("sdk", pin));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const result = restoreSdk(root, process.env.STUDIO_SDK_ARCHIVE);
  console.log("Studio SDK", result.version, "contract", result.contract, result.files, "files,", result.changed, "changed");
}
