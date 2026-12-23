import { readFile,writeFile,mkdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

async function directory(action,amount){
  const selector=".manual-tool-directory-list";
  const one=s=>document.querySelector(selector+" "+s);
  const rows=()=>[...document.querySelectorAll(selector+" .tool-center-grid[aria-busy=false] article")];
  const pause=async()=>new Promise(r=>setTimeout(r,100));
  const wait=async(fn,label)=>{
    for(let n=0;n<85;n++){
      const el=fn();
      if(el)return el;
      await pause();
    }
    throw Error("Favorite transfer: "+label);
  };
  const pressed=()=>rows().map(c=>c.querySelector('button[aria-pressed="true"]')!==null);
  const fav=()=>document.querySelectorAll(".manual-tool-directory-list > fieldset:first-of-type > button[aria-pressed]")[1];
  const ready=()=>one(".favorite-transfer .ui-toolbar button:enabled");
  if(action==="open"){
    await wait(()=>rows().length>=3&&fav()&&!fav().disabled,"fresh catalog");
    const initial=pressed().filter(Boolean).length;
    if(initial!==0&&amount>0) throw Error("Unexpected existing favorites");
    for(let n=0;n<amount;n++){
      const favorite=await wait(()=>rows()[n]?.querySelector('button[aria-pressed=false]:enabled'),"favorite control "+n);
      favorite.click();
      await wait(()=>pressed()[n],"persist favorite "+n);
      await pause();
    }
    fav().click();
    const open=await wait(()=>one(".favorite-transfer summary"),"transfer control");
    open.click();
    await wait(()=>ready()&&rows().length===(amount||3),"loaded favorites "+(amount||3));
    return rows().map(c=>c.querySelector("h2").textContent);
  }
  if(action==="export"){
    (await wait(ready,"export")).click();
    return true;
  }
  const merge=()=>one(".favorite-transfer .ui-button--primary");
  await wait(()=>merge()&&one(".favorite-transfer li"),"preview ready");
  const preview=[...document.querySelectorAll(".favorite-transfer li")].map(n=>n.innerText);
  const before=rows().length;
  if(action==="noAdditions"){
    if(!merge().disabled||before!==3||preview.length!==3) throw Error("Unexpected merge offer");
    return {before,preview};
  }
  if(before!==1||merge().disabled||preview.length!==5)throw Error("Preview changed favorites or skipped review");
  if(action==="cancel"){
    merge().nextElementSibling.click();
    await wait(()=>!merge(),"cancelled");
    if(rows().length!==1)throw Error("Unconfirmed changes");
    return {before,preview};
  }
  if(action!=="merge")throw Error("Invalid phase");
  merge().click();
  await wait(()=>!merge()&&rows().length===3&&ready(),"merged and refreshed");
  return {before,after:rows().length,preview};
}
export async function favorites({command,evaluate,capture,phase,root}){
  const first=phase==="first", target=phase==="other";
  const folder=join(root,phase);
  await mkdir(folder,{recursive:true});
  const output=join(folder,"zicode-tool-favorites.json");
  const load=async path=>JSON.parse(await readFile(path,"utf8"));
  async function exportFile(){
    await command("Page.setDownloadBehavior",{behavior:"allow",downloadPath:folder});
    await evaluate(directory,"export");
    for(let n=0;n<120;n++){
      await delay(80);
      let doc;
      try{doc=await load(output);}catch{continue;}
      assert.deepEqual(Object.keys(doc).sort(),["format","ids"]);
      assert.equal(doc.format,"zicode.tool-favorites/1");
      assert.equal(doc.ids.length,3);
      assert.equal(new Set(doc.ids).size,3);
      for (const id of doc.ids)assert.match(id,/^(manual\.tool|view\.operation):[0-9a-f]{64}$/);
      return doc;
    }
    throw Error("No tool favorites JSON download");
  }
  async function preview(file){
    const {root:{nodeId}}=await command("DOM.getDocument");
    const input=await command("DOM.querySelector",{nodeId,selector:'.favorite-transfer input[type="file"]'});
    assert(input.nodeId);
    await command("DOM.setFileInputFiles",{nodeId:input.nodeId,files:[file]});
    await delay(450);
  }
  const titles=await evaluate(directory,"open",first?3:target?1:0);
  const result={phase,titles};
  if(first){
    result.count=(await exportFile()).ids.length;
  }else{
    const fromA=await load(join(root,"first","zicode-tool-favorites.json"));
    if(target){
      const test=join(folder,"fixture.json");
      await writeFile(test,JSON.stringify({...fromA,ids:[...fromA.ids,fromA.ids[1],"manual.tool:"+"e".repeat(64)]}));
      await preview(test);
      await capture("preview");
      result.cancelled=await evaluate(directory,"cancel");
      await preview(test);
      result.merged=await evaluate(directory,"merge");
      assert.deepEqual((await exportFile()).ids,fromA.ids);
    }else{
      const other=join(root,"other","zicode-tool-favorites.json");
      assert.deepEqual((await load(other)).ids,fromA.ids);
      await preview(other);
      result.noDuplicates=await evaluate(directory,"noAdditions");
      assert.deepEqual((await exportFile()).ids,fromA.ids);
    }
  }
  return result;
}
