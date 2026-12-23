import { strict as assert } from "node:assert";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, toNamespacedPath } from "node:path";

const [, , target, framework = "astro", mode = "seed"] = process.argv;
assert(target && ["astro", "hugo"].includes(framework) && ["seed", "verify", "correct", "verify-restart"].includes(mode));
const root = resolve(target);
if (mode === "seed") {
  mkdirSync(root, {recursive:true});
  assert.deepEqual(readdirSync(root), [], "Use an empty isolated directory");
}
assert(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
const astro = framework === "astro";
const posts = astro ? "src/content/blog" : "content/posts";
const pub = astro ? "public" : "static";
const template = astro ? "src/layouts/base.astro" : "layouts/base.html";
const files = {};
const img = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
for (const file of ["shared.png","layout.png","orphan.png"]) files[pub+"/"+file] = img;
files[template]='<img src="/layout.png">\n'+ (astro?'<img src={image}>':'<img src="{{ .Params.image }}">')+'\n';
files[astro ? "astro.config.mjs" : "hugo.toml"] = astro ? "export default {};\n" : 'title = "Offline test"\n';
function add(path,title,fields,body) {
  files[posts+"/"+path] = ["---","title: "+title, (astro?"pubDate":"date")+": 2026-01-01",...fields, "---", body,""].join("\n");
}
add("guide/post.md", "StudioFixtureTarget", [], "# 标题\n## 二");
add("other/post.md", "StudioFixtureOther", [], "# 标题");
const tags=["tags: [LegacyABC, KeepTag]",'custom: "保留原始字段" # retained'];
add("guide/ref.md","SelectedReference", tags, '[Chosen](./post.md?q=2#标题 "title")\n[Preserve](./post.md#二)\n[Other](../other/post.md#标题)');
add("unselected.md", "Untouched", tags, "[Unselected](./guide/post.md#标题)");
add("anchor.md","Anchor", [], "# 入门 指南");
add("draft.md","Draft", ["draft: true","heroImage: /shared.png"], "draft fixture");
add("links.md","ReviewArticle", ["heroImage: /shared.png"], [
  "[Valid](./anchor.md#入门-指南)",
  "[Absent](./void.md)",
  "[Draft](./draft.md)",
  "[Bad](./anchor.md#错误)",
  "[Outside](https://example.invalid/external)",
  "~~~md", "[Code](./ignored.md)", "![](example.png)",' <img src="example.png">',"~~~",
].join("\n"));
add("pictures.md","ReviewPictures", [], [
  "![ok](/shared.png)",
  "![](/shared.png)",
  '<img src="/shared.png">',
  '<img alt="" src="/shared.png">',
  "~~~md",'<img src="ignored.png">',"![](ignored.png)","~~~",
].join("\n"));
const route = (astro ? "permalink: /" : "url: ") + "guide/start";
add("release.md","PermalinkRelease", [route+"/","lang: zh-CN"], "release");
add("archive.md","PermalinkArchive", [route,"language: zh_cn"], "archive");
add("release.en.md","PermalinkEnglish", [route,"locale: en"], "English");
if (mode === "seed") {
  for (const [name, contents] of Object.entries(files)) {
    const file=join(root,name);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,contents,{flag:"wx"});
  }
} else {
  const ref=posts+"/guide/ref.md", pictures=posts+"/pictures.md", archive=posts+"/archive.md";
  files[ref]=files[ref].replace("./post.md?q=2#标题","/news/moved?q=2#标题").replace("LegacyABC",'"CanonicalXYZ"');
  files[pictures]=files[pictures].replace('<img src="/shared.png">','<img alt="checked" src="/shared.png">').replace("![](/shared.png)","![caption](/shared.png)");
  const fixed = files[archive].replace("guide/start","guide/archive");
  if (mode === "verify-restart") files[archive]=fixed;
  for (const [name, contents] of Object.entries(files)) {
    const path=join(root,name);
    assert(lstatSync(path).isFile() && realpathSync.native(path)===join(realpathSync.native(root),name));
    assert(readFileSync(path).equals(Buffer.from(contents)), "Unexpected file bytes: "+name);
  }
  if (mode === "correct") writeFileSync(join(root,archive),fixed);
}
console.log(JSON.stringify({framework,mode,files:Object.keys(files).length,profilePath:toNamespacedPath(realpathSync.native(root))}));
