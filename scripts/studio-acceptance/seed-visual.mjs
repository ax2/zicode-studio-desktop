import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { crc32, deflateSync } from "node:zlib";

const [input, mode="create", expected] = process.argv.slice(2);
assert(input && ["create","move","check"].includes(mode), "Use seed-visual.mjs <empty-directory> [move|check <preview-sha256>]");
const root=resolve(input);
if (mode==="create" && !existsSync(root)) mkdirSync(root, {recursive:true});
assert(root !== dirname(root));
assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
const real=(path)=>realpathSync.native(path).toLowerCase();
assert.equal(real(root),root.toLowerCase(),"Use a real local fixture directory");
const file=(name)=>join(root,name);
const sha=(bytes)=>createHash("sha256").update(bytes).digest("hex");
const u32=n=>{const b=Buffer.alloc(4); b.writeUInt32BE(n);return b;};
function chunk(tag,data) {
  const full=Buffer.concat([Buffer.from(tag),data]);
  return Buffer.concat([u32(data.length),full,u32(crc32(full))]);
}
function png(w,h,rgba) {
  const pixels=Buffer.alloc((w*4+1)*h);
  for(let i=0;i<h;i++)for(let j=0;j<w;j++)
    pixels.set(rgba,(w*4+1)*i+1+j*4);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a","hex"),
    chunk("IHDR",Buffer.concat([u32(w),u32(h),Buffer.from([8,6,0,0,0])])),
    chunk("IDAT",deflateSync(pixels)),chunk("IEND",Buffer.alloc(0)),
  ]);
}
const wide=png(240,120,[224,32,48,255]), tall=png(120,240,[16,172,64,255]);
const alpha=png(200,200,[16,48,236,128]), single=png(123,84,[96,17,129,255]);
const files={
  "managed/same.png":wide, "managed/tall.png":tall, "managed/alpha.png":alpha,
  "linked/same.png":png(160,120,[236,184,24,255]), "linked/alias.png":wide,
  "linked/lost.png":png(80,110,[241,104,24,255]), "linked/single.png":single,
  "replacements/same.png":tall, "replacements/copy-a.png":wide,
  "replacements/copy-b.png":wide,"replacements/single-new.png":single,
  "occupied.png":png(10,10,[35,36,37,255]),
};
if (mode==="create") {
  assert.equal(readdirSync(root).length,0,"Use a fresh isolated directory");
  for(const dir of ["managed","linked","replacements","offline"])mkdirSync(file(dir));
  for(const [name,bytes] of Object.entries(files))writeFileSync(file(name),bytes,{flag:"wx"});
  writeFileSync(file(".studio-visual-fixture"),"Visual assets 8 9 10 v1\n",{flag:"wx"});
} else {
  assert.equal(readFileSync(file(".studio-visual-fixture"),"utf8"),"Visual assets 8 9 10 v1\n");
  for (const d of ["managed","linked","replacements","offline"]) {
    assert.equal(real(file(d)),file(d).toLowerCase());
    assert(lstatSync(file(d)).isDirectory());
  }
}
const moved = mode==="check" && readdirSync(file("offline")).length>0;
for(const [name,bytes] of Object.entries(files)) {
  const full=file(moved ? name.replace(/^linked\//,"offline/"):name);
  assert(lstatSync(full).isFile());
  assert.equal(real(full),full.toLowerCase());
  assert.equal(sha(readFileSync(full)),sha(bytes),name);
}
if (mode==="move") {
  assert.deepEqual(readdirSync(file("offline")),[]);
  for(const name of Object.keys(files).filter(name=>name.startsWith("linked/"))) {
    const to=file(name.replace(/^linked\//,"offline/"));
    assert(!existsSync(to));
    renameSync(file(name),to);
  }
}
const result={mode,checkedImages:Object.keys(files).length,offline:readdirSync(file("offline")).length};
if (mode==="check" || (mode==="move" && expected)) {
  const bytes=readFileSync(file("sheet.png"));
  const digest=sha(bytes);
  if(expected)assert.equal(digest,expected,"Preview must match saved PNG exactly");
  assert.equal(bytes.readUInt32BE(16),768);
  assert.equal(bytes.readUInt32BE(20),288);
  for(const name of [root,"same.png","tall.png","alpha.png"])assert(!bytes.includes(Buffer.from(name)));
  const chunks=[];
  for(let i=8;i<bytes.length;) {
    const len=bytes.readUInt32BE(i);
    const tag=bytes.toString("ascii",i+4,i+8);
    assert(["IHDR","IDAT","IEND"].includes(tag));
    assert.equal(bytes.readUInt32BE(i+8+len),crc32(bytes.subarray(i+4,i+8+len)));
    i+=12+len;
    chunks.push(tag);
  }
  assert(chunks.at(-1)==="IEND" && chunks.includes("IDAT"));
  Object.assign(result,{savedSha256:digest,size:bytes.length,matchedPreview:Boolean(expected),chunks});
}
console.log(JSON.stringify(result));
