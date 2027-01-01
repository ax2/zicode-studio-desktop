// Trusted stable checkout only. Treat the downloaded installer as inert bytes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { desktop, validateManifest } from "./studio-development-contract.mjs";

const url = "https://github.com/" + desktop;
const manifestName = "studio-development.json";
const sums = "SHA256SUMS.txt";
const read = path => JSON.parse(readFileSync(path, "utf8"));
const cli = (bin, args, input) => execFileSync(bin, args, {
  encoding: "utf8", windowsHide: true, timeout: 600_000, maxBuffer: 16 * 1024 * 1024, input,
});
const api = (path, method, data) => JSON.parse(cli("gh",
  ["api", "repos/" + desktop + "/" + path, ...(method ? ["--method", method, "--input", "-"] : [])],
  data && JSON.stringify(data)));

export function notes(doc, digest) {
  const names = ["桌面", "SDK", "博客", "浏览器", "邮件", "备忘", "工具中心", "视觉中心"];
  const rows = [doc.desktop, ...doc.sources].map(({ repository, revision, branch, version }, i) =>
    "| " + names[i] + " | [" + repository + "](https://github.com/" + repository + ") | " + branch +
    " | " + version + " | [" + revision.slice(0, 12) + "](https://github.com/" + repository + "/commit/" + revision + ") |");
  return [
    "## Windows x64 开发版",
    "",
    "用于体验 SDK 和六个应用主干的最新集成。功能可能仍有变化。日常使用可下载[正式版](" + url + "/releases/latest)。",
    "",
    "- 运行 `" + doc.installer + "` 将原位替换当前桌面程序。请先备份重要资料并从托盘完全退出 Studio。",
    "- 与正式版共用安装目录、数据和设置，包括对话、模型配置和凭据权限。开发版中的修改和删除会直接影响日常资料。",
    "- 旧版 ZiCode Studio Dev 的独立资料不会自动迁移。切回正式版时请核对数据兼容性。[安装和恢复说明](" + url + "/blob/" + doc.desktop.revision + "/docs/windows-development.md)。",
    "- 直接在「设置 → 模型」添加服务商即可开始对话，支持[为各应用单独选模型](" + url + "/blob/" + doc.desktop.revision + "/docs/studio-models.md)。",
    "",
    "## 构建来源",
    "",
    "项目版本是各仓库当时声明的版本，实际源码以提交为准。完整提交和源码摘要见 `" + manifestName + "`。",
    "",
    "| 项目 | 仓库 | 分支 | 项目版本 | 提交 |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "安装包 SHA-256 为 `" + digest + "`。",
    "",
    "[按项目查看已知问题](https://github.com/users/ax2/projects/4) · [开发版说明](" + url + "/blob/" + doc.desktop.revision + "/docs/windows-development.md)",
  ].join("\n");
}

export async function asset(dir, name) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= 2 ** 31);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return { name, size: stat.size, sha256: hash.digest("hex") };
}

export function verifyRelease(result, doc, files, draft) {
  assert.equal(result.tag_name, doc.tag);
  assert.equal(result.target_commitish, doc.desktop.revision);
  assert.equal(result.draft, draft);
  assert.equal(result.prerelease, true);
  assert.equal(result.assets.length, files.length);
  for (const file of files) {
    const remote = result.assets.find(item => item.name === file.name);
    assert.equal(remote?.state, "uploaded");
    assert.equal(remote.size, file.size);
    assert.equal(remote.digest, "sha256:" + file.sha256);
    if (!draft) assert.equal(remote.browser_download_url, url + "/releases/download/" + doc.tag + "/" + file.name);
  }
}

async function publish(dir, env) {
  const head = cli("git", ["rev-parse", "--verify", "HEAD"]).trim();
  const info = await asset(dir, manifestName);
  assert(info.size < 32768);
  assert.equal(info.sha256, env.MANIFEST_SHA256);
  const doc = read(join(dir, manifestName));
  validateManifest(doc, env, head, read("src-tauri/tauri.conf.json").version);
  assert.deepEqual(readdirSync(dir).sort(), [doc.installer, manifestName].sort());
  const installer = await asset(dir, doc.installer);
  assert.equal(installer.sha256, env.INSTALLER_SHA256);
  writeFileSync(join(dir, sums), [installer, info].map(f => f.sha256 + "  " + f.name + "\n").join(""), { flag: "wx" });
  const files = [installer, info, await asset(dir, sums)];
  const stable = api("releases/latest");
  assert(!stable.draft && !stable.prerelease && /^v\d+\.\d+\.\d+$/.test(stable.tag_name));
  assert.equal(api("git/ref/heads/stable").object.sha, head, "Desktop stable moved, build again");
  const ensureFree = () => assert(!api("git/matching-refs/tags/" + doc.tag)
    .some(ref => ref.ref === "refs/tags/" + doc.tag), "Refusing to reuse a tag");
  ensureFree();
  assert(!api("releases?per_page=100").some(item => item.tag_name === doc.tag), "Release exists");
  const attributes = { prerelease: true, make_latest: "false" };
  const draft = api("releases", "POST", {
    ...attributes, draft: true, tag_name: doc.tag, target_commitish: head,
    name: "ZiCode Studio Desktop " + doc.version + " · Windows x64 开发版",
    body: notes(doc, installer.sha256),
  });
  verifyRelease(draft, doc, [], true);
  cli("gh", ["release", "upload", doc.tag, "--repo", desktop, ...files.map(f => join(dir, f.name))]);
  const path = "releases/" + draft.id;
  verifyRelease(api(path), doc, files, true);
  ensureFree();
  const published = api(path, "PATCH", { ...attributes, draft: false });
  verifyRelease(published, doc, files, false);
  assert.equal(api("git/ref/tags/" + doc.tag).object.sha, head);
  assert.equal(api("releases/latest").id, stable.id, "Check the official Latest pointer");
  console.log(published.html_url, installer.sha256, "Stable Latest:", stable.tag_name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await publish(resolve(process.argv[2]), process.env);
}
