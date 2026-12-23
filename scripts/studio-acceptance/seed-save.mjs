import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
assert.equal(process.env.STUDIO_RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(process.env.GITHUB_REPOSITORY,"ax2/zicode-studio-desktop");
assert.equal(root,join(process.env.RUNNER_TEMP,"studio-check-save","fixture"));
const fixtures = resolve(dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures");
const hash = data => createHash("sha256").update(data).digest("hex");
const write = (dest, data) => writeFile(dest, data, {flag:"wx"});
await mkdir(root);
for (const [id, name, receipt] of [
  ["json", "devtools-json-file-0.1.0-candidate-91", "42cd9edac84374a2c1671f1e0355273783fa56d43e54869c02861aaf40f97a96"],
  ["compare","devtools-compare-precise/compare-0.1.1-candidate-01", "712b7e088fa54f2dda1cd43e2b4763d79bbb9a70e89960a104843b76bd6d99f3"],
]) {
  const index = await readFile(join(fixtures,name+"-verification.json"));
  assert.equal(hash(index),receipt);
  const {pluginId,files} = JSON.parse(index);
  for (const file of files) {
    assert.ok(/^[\w.-]+(?:\/[\w.-]+)*$/.test(file.path) && !file.path.includes(".."));
    const source = join(fixtures,name,file.path);
    assert.ok((await lstat(source)).isFile());
    const bytes = await readFile(source);
    assert.equal(bytes.length,file.size);
    assert.equal(hash(bytes),file.sha256);
    const dest = join(root,id,file.path);
    await mkdir(dirname(dest),{recursive:true});
    await write(dest,bytes);
  }
  console.log("Verified frozen fixture",pluginId,files.length,receipt);
}
await write(join(root,"original.json"),'{ "b":2, "a": [1,true,null] }');
await write(join(root,"occupied.json"),'{"protected":"first edition"}');
await write(join(root,".studio-save-fixture"),"Studio export 1383 v1");
