import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Called in the verified installed Studio WebView. Use the actual plugin
// review, activation, file-sharing and save controls throughout.
async function step(kind, action, file) {
  const visible = node => node?.getClientRects().length &&
    !node.closest("[hidden],.hidden,.plugin-surface-hidden");
  const list = selector => [...document.querySelectorAll(selector)].filter(visible);
  const button = (scope, labels) => list(scope+" button:enabled:not([aria-disabled=true])")
    .find(el=>labels.includes(el.innerText.trim()));
  const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const check = (value,msg) => { if (!value) throw Error(msg); };
  const wait = async (read,label) => {
    for (let n=0;n<240;n++) {
      const result=read();
      if (result) return result;
      await pause(100);
    }
    const nodes=list(".plugin-manager-preview,.tool-detail,.plugin-resource-save[open]");
    throw Error("Missing "+label+" at "+action+" ("+kind+") "+nodes.map(n=>n.innerText).join("\n").slice(-630));
  };
  const select = async (scope,...labels) => {
    const target=await wait(()=>button(scope,labels),labels[0]);
    target.scrollIntoView({block:"center"});
    target.click();
    await pause(180);
  };
  const json=kind==="json";
  const preview=".plugin-manager-preview";
  const detail=".tool-detail";
  const panel="dialog.plugin-resource-save[open]";
  const another=["Choose another location…","选择其他位置…"];
  const replace=["Confirm replace file","确认覆盖文件"];
  const save=["Confirm save file","确认保存文件"];
  const open=["Open Tool Center","打开工具中心"];
  const saveAs = async () => {
    if(json){
      await select(".tool-resource-output","Save a copy…","另存副本…");
      await select(panel,...another);
    }else{
      await select(detail,"Save diff report as text…","将差异报告另存为文本…");
    }
  };
  if(action==="activate"){
    const id=json?"com.zicode.devtools.json-file":"com.zicode.devtools.compare";
    const grant=json?"resource.read":"pi.tools.register";
    await select(".tool-center-header","Manage plugins","管理插件");
    await select(".plugin-manager-actions","Install local plugin","安装本地插件");
    const review=["Install reviewed plugin","安装已核对插件"];
    const submit=await wait(()=>button(preview,review),"local plugin review");
    const card=submit.closest(preview);
    check(card.querySelector("code")?.textContent===id,"wrong fixture");
    check([...card.querySelectorAll("p")].some(p=>p.innerText.trim().split(/[:：]/).pop().trim()===grant),"unexpected declared permissions");
    submit.click();
    const field=await wait(()=>list(".plugin-onboarding-permissions")[0],"plugin activation");
    const boxes=field.querySelectorAll("input[type=checkbox]");
    check(boxes.length===1&&!boxes[0].checked&&!boxes[0].disabled,"unexpected grant");
    if (json) boxes[0].click();
    await pause(180);
    check(boxes[0].checked===json,"unexpected grant choice");
    if (json) await select(preview,"Authorize and enable","授权并启用");
    else await select(preview,"Enable plugin","启用插件");
    await wait(()=>button(preview,open),"enabled tool list");
    return {id, granted:json?[grant]:[]};
  }
  if(action==="execute"){
    const title=json?"JSON 文件格式化":"文本差异对比";
    await wait(()=>list("button[data-installed-tool-access]").length>0,"fresh tool list");
    const direct=list("button[data-installed-tool-access]").find(b=>b.innerText.endsWith(title));
    if(direct){direct.click();}
    else{
      await select(preview,...open);
      const row=await wait(()=>list(".manual-tool-directory-list article").find(c=>c.querySelector("h2")?.innerText===title),"installed "+title);
      row.querySelector("button[data-directory-tool]:enabled").click();
    }
    if(json){
      await select(detail,"Choose original JSON file…","选择 JSON 原件…");
      const confirm=await wait(()=>button(detail,["Confirm file sharing","确认提供文件"]),"source JSON");
      check(confirm.closest(detail).innerText.includes("original.json"),"wrong source name");
      confirm.click();
      await select(detail,"Format JSON file","格式化 JSON 文件");
      await wait(()=>button(".tool-resource-output",["Save a copy…","另存副本…"]),"formatted JSON");
      return true;
    }
    const inputs=await wait(()=>{
      const nodes=list(".tool-detail form .tool-input-field textarea:enabled");
      return nodes.length===2&&nodes;
    },"two diff fields");
    for(const [idx,value] of ["共享行\n旧稿1383","共享行\n新稿1383"].entries()){
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(inputs[idx],value);
      inputs[idx].dispatchEvent(new Event("input",{bubbles:true}));
      await pause(160);
    }
    (await wait(()=>list(".tool-detail form button[type=submit]:enabled")[0],"execute text comparison")).click();
    await wait(()=>button(detail,["Save diff report as text…","将差异报告另存为文本…"]),"captured diff report");
    const value=list(".tool-detail textarea[data-tool-result]")[0]?.value;
    check(value?.includes("旧稿1383") && value.includes("新稿1383"),"not the requested diff");
    return value;
  }
  const target=()=>list(panel).find(p=>p.innerText.includes(file));
  if(["collision","retry","rename"].includes(action)){
    if(action==="retry") await select(panel,...another); else await saveAs();
    const replacing=action==="collision"&&json;
    const status=await wait(()=>target()&&button(panel,replacing?replace:save)&&target(),"chosen destination "+file);
    check(status.innerText.includes(json?"application/json":"text/plain"),"unexpected MIME");
    return {file,operation:replacing?"replace":"create"};
  }
  check(target(),"incorrect current file");
  if(action==="conflict"){
    await select(panel,...(json?replace:save));
    await wait(()=>button(panel,another),"choose again after conflict");
    const status=target().querySelector("[role=status]").textContent;
    const expected=json?/selected destination changed|所选目标已更改/i:/Nothing was overwritten|未覆盖任何内容/i;
    check(expected.test(status)&&!button(panel,save)&&!button(panel,replace),"unexpected conflict "+status);
    return status;
  }
  if(action==="cancel"){
    await select(panel,"Cancel save","取消保存");
    await wait(()=>list(panel).length===0,"closed preview");
    return true;
  }
  if(action==="confirm"){
    await select(panel,...save);
    await wait(()=>{
      const text=target()?.querySelector("[role=status]")?.textContent;
      return text?.includes(file)&&/Saved copy|已另存副本/.test(text)&&text;
    },"successful save receipt");
    check(!button(panel,save)&&!button(panel,replace),"stale confirmation");
    return true;
  }
  if(action==="close"){await select(panel,"Close","关闭");return true;}
  throw Error("Unknown save step");
}

export async function save({evaluate, capture, phase, root}) {
  assert.equal(phase,"first");
  assert.equal(process.env.STUDIO_RUNNER_ENVIRONMENT,"github-hosted");
  assert.equal(process.env.GITHUB_REPOSITORY,"ax2/zicode-studio-desktop");
  assert.equal(root,join(process.env.RUNNER_TEMP,"studio-check-save","fixture"));
  const path=name=>join(root,name);
  const original='{ "b":2, "a": [1,true,null] }';
  const formatted='{\n  "a": [\n    1,\n    true,\n    null\n  ],\n  "b": 2\n}';
  const first='{"protected":"first edition"}';
  const other='{"protected":"new owner"}';
  const text="同名文件先到，请保留。";
  async function expectBytes(name,data){
    assert.ok((await lstat(path(name))).isFile());
    assert.deepEqual(await readFile(path(name)),Buffer.from(data));
  }
  await expectBytes(".studio-save-fixture","Studio export 1383 v1");
  await expectBytes("occupied.json",first);
  await expectBytes("original.json",original);
  const results=[];
  for (const [kind,ext,collision] of [["json","json","occupied.json"],["text","txt","contended.txt"]]){
    const call=async(action,file)=>{
      console.log("Running save acceptance",kind,action);
      return evaluate(step,kind,action,file??"");
    };
    const plugin=await call("activate");
    await capture(kind+"-enabled");
    const executed=await call("execute");
    const expected=kind==="json"?formatted:executed;
    await capture(kind+"-worker");
    const preview=await call("collision",collision);
    await capture(kind+"-preview");
    if(kind==="json"){
      await expectBytes(collision,first);
      await assert.rejects(lstat(path("first-edition.json")),{code:"ENOENT"});
      await rename(path(collision),path("first-edition.json"));
      await writeFile(path(collision),other,{flag:"wx"});
    } else{
      await writeFile(path(collision),text,{flag:"wx"});
    }
    const conflict=await call("conflict",collision);
    await capture(kind+"-conflict");
    await expectBytes(collision,kind==="json"?other:text);
    const cancelled="cancelled."+ext;
    await call("retry",cancelled);
    await call("cancel",cancelled);
    await assert.rejects(lstat(path(cancelled)),{code:"ENOENT"});
    const saved="renamed."+ext;
    await call("rename",saved);
    await assert.rejects(lstat(path(saved)),{code:"ENOENT"});
    await call("confirm",saved);
    await capture(kind+"-receipt");
    await expectBytes(saved,expected);
    await expectBytes("original.json",original);
    await expectBytes("first-edition.json",first);
    await expectBytes("occupied.json",other);
    if(kind==="text")await expectBytes("contended.txt",text);
    results.push({plugin, preview, conflict, cancelled, saved, bytes:Buffer.byteLength(expected),sha256:createHash("sha256").update(expected).digest("hex")});
    console.log("Verified saved output",JSON.stringify(results.at(-1)));
    if(kind==="json")await call("close",saved);
  }
  assert.deepEqual((await readdir(root)).sort(),[".studio-save-fixture","compare","contended.txt","first-edition.json","json","occupied.json","original.json","renamed.json","renamed.txt"]);
  return {phase, results, verified:"source, displaced original, competing files, cancelled writes, renamed outputs"};
}
