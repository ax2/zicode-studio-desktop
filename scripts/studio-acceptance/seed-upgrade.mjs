// Create three disposable test packages. The signing key is ephemeral and never written.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
const root=process.argv[2];
assert.equal(process.env.GITHUB_REPOSITORY,"ax2/zicode-studio-desktop");
assert.equal(process.env.STUDIO_RUNNER_ENVIRONMENT,"github-hosted");
assert.equal(root,join(process.env.RUNNER_TEMP,"studio-check-upgrade","fixture"));
await mkdir(root);
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const raw=publicKey.export({type:"spki",format:"der"}).subarray(-32);
const publisher={name:"Studio Test 1613",keyId:hash(raw),publicKey:raw.toString("base64")};
const packages={};
const pluginId="com.example.studio-upgrade";
for(const version of [1,2,3]){
  const folder=join(root,"stage-"+version);
  await mkdir(join(folder,"runtime"),{recursive:true});
  const tools=version===1?[["sample.echo","Studio Original"],["sample.previous","Studio Retired"]]:
    [["sample.echo","Studio Renamed"],[version===3?"sample.echo":"sample.next","Studio Replacement"]];
  const manifest={
    schemaVersion:1,id:pluginId,name:"Studio Upgrade Demo",description:"Synthetic package for the installed plugin manager",
    publisher:publisher.name,version:version+".0.0",engines:{pluginApi:"^1.0.0"},runtime:{worker:"runtime/worker.js"},
    contributes:{capabilities:tools.map(([id,title])=>({id,title,inputSchema:{type:"object",
      properties:{text:{type:"string",maxLength:8192}},required:["text"],additionalProperties:false}}))},
    permissions:{required:[],optional:version===1?[]:[{name:"pi.tools.register",reason:"Test new permission 1613"}]},
  };
  const contents={
    "plugin.json":JSON.stringify(manifest),
    "runtime/worker.js":tools.map(([id])=>'zicode.capabilities.register("'+id+'", input => ({ text: "Echo '+version+' " + input.text }));').join("\n"),
  };
  const files=[];
  for(const [path,data] of Object.entries(contents)){
    const buf=Buffer.from(data);
    await writeFile(join(folder,path),buf,{flag:"wx"});
    files.push({path,sha256:hash(buf),size:buf.length});
  }
  const payload={schemaVersion:1,publisher,files};
  const signature=sign(null,Buffer.from(JSON.stringify(payload)),privateKey).toString("base64");
  await writeFile(join(folder,"package.json"),JSON.stringify({...payload,signature}),{flag:"wx"});
  const output=join(root,"sample-"+version+".zicode-plugin");
  execFileSync(join(process.env.SystemRoot,"System32","tar.exe"),
    ["-c","--format","zip","-f",output,"package.json","plugin.json","runtime/worker.js"],{cwd:folder,windowsHide:true});
  packages[version]=hash(await readFile(output));
}
const receipt={pluginId,fingerprint:publisher.keyId,packages};
await writeFile(join(root,"receipt.json"),JSON.stringify(receipt),{flag:"wx"});
console.log("Ephemeral publisher and synthetic package hashes",receipt);
