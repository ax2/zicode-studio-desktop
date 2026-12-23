import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";

const [input, stage="seed"] = process.argv.slice(2);
assert(input && process.env.RUNNER_TEMP, "isolated fixture directory required");
assert(["seed","check-first","check-restart"].includes(stage));
const root=resolve(input);
assert.equal(root.toLowerCase(),resolve(realpathSync(process.env.RUNNER_TEMP),"studio-check-browser","fixture").toLowerCase());
if(stage==="seed")mkdirSync(root);
assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
assert.equal(realpathSync(root).toLowerCase(),root.toLowerCase());
const item=key=>join(root,key);
const text=name=>readFileSync(item(name),"utf8");
const mark="Studio browser #6 #7 #8 only\n";
const source=`<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
<DT><H3>StudioShare</H3>
<DL><p>
<DT><A HREF="https://example.test/first">StudioAlpha</A>
<DT><H3>StudioNested</H3>
<DL><p>
<DT><A HREF="https://example.test/first?q=one">StudioQuery</A>
<DT><A HREF="https://example.test/first#part">StudioAnchor</A>
</DL><p>
<DT><H3>StudioEmpty</H3>
<DL><p>
</DL><p>
<DT><A HREF="https://example.test/First">StudioUppercase</A>
</DL><p>
<DT><H3>StudioExcluded</H3>
<DL><p>
<DT><A HREF="https://EXAMPLE.test:443/first">StudioBeta</A>
<DT><A HREF="https://example.test:444/first">StudioOtherPort</A>
</DL><p>
</DL><p>
`;
const files={"source.html":source, ".studio-browser-fixture":mark,"occupied.html":"Studio synthetic collision, never overwrite\n"};
if (stage==="seed") {
  for(const [key,body] of Object.entries(files)) writeFileSync(item(key),body,{flag:"wx"});
} else {
  for(const [key,body] of Object.entries(files)) assert.equal(text(key),body,key+" changed");
  assert.deepEqual(readdirSync(root).sort(),[...Object.keys(files),"selected.html"].sort());
  const exported=text("selected.html").replace(/\r/g,"");
  assert.match(exported,/^<!DOCTYPE NETSCAPE-Bookmark-file-1>/);
  const start=source.indexOf("<DT><H3>StudioShare");
  const end=source.indexOf("<DT><H3>StudioExcluded");
  const only=source.slice(0,start)+source.slice(start,end)+"</DL><p>\n";
  const normalize=body=>body.replace(/>\s+</g,"><").trim();
  assert.equal(normalize(exported),normalize(only),"Exported HTML should contain only selected bookmarks, folders, and exact original order");
  const summary={stage,links:4,folders:3,sha256:createHash("sha256").update(exported).digest("hex"),occupied:"unchanged"};
  console.log(JSON.stringify(summary));
}
