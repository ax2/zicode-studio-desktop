// Create three disposable test packages. The signing key is ephemeral and never written.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { join } from "node:path";
// Signed packages use WASI. Echo the real request envelope inside a versioned result.
// The test inputs are short and the Worker provides a bounded, in-memory stdin pipe.
function echoModule(version){
  const prefix='{"version":'+version+',"call":';
  const escaped=[...Buffer.from(prefix)].map(b=>"\\"+b.toString(16).padStart(2,"0")).join("");
  return `(module
    (import "wasi_snapshot_preview1" "fd_read" (func $read (param i32 i32 i32 i32) (result i32)))
    (import "wasi_snapshot_preview1" "fd_write" (func $write (param i32 i32 i32 i32) (result i32)))
    (memory (export "memory") 1)
    (data (i32.const 256) "${escaped}")
    (func (export "_start")
      (local $size i32)
      (i32.store (i32.const 0) (i32.const ${256+prefix.length}))
      (i32.store (i32.const 4) (i32.const 16384))
      (drop (call $read (i32.const 0) (i32.const 0) (i32.const 1) (i32.const 8)))
      (local.set $size (i32.add (i32.load (i32.const 8)) (i32.const ${prefix.length})))
      (i32.store8 (i32.add (local.get $size) (i32.const 256)) (i32.const 125))
      (i32.store (i32.const 0) (i32.const 256))
      (i32.store (i32.const 4) (i32.add (local.get $size) (i32.const 1)))
      (drop (call $write (i32.const 1) (i32.const 0) (i32.const 1) (i32.const 12)))
    ))`;
}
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
    publisher:publisher.name,version:version+".0.0",engines:{pluginApi:"^1.0.0"},runtime:{wasi:"runtime/worker.wasm"},
    contributes:{capabilities:tools.map(([id,title])=>({id,title,inputSchema:{type:"object",
      properties:{text:{type:"string",maxLength:8192}},required:["text"],additionalProperties:false}}))},
    permissions:{required:[],optional:version===1?[]:[{name:"pi.tools.register",reason:"Test new permission 1613"}]},
  };
  const contents={
    "plugin.json":JSON.stringify(manifest),
    "runtime/worker.wasm":echoModule(version),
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
    ["-c","--format","zip","-f",output,"package.json","plugin.json","runtime/worker.wasm"],{cwd:folder,windowsHide:true});
  packages[version]=hash(await readFile(output));
}
const receipt={pluginId,fingerprint:publisher.keyId,packages};
await writeFile(join(root,"receipt.json"),JSON.stringify(receipt),{flag:"wx"});
console.log("Ephemeral publisher and synthetic package hashes",receipt);
