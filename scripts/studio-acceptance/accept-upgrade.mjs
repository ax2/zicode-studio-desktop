import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
async function interact(action,receipt) {
  const visible=el=>el?.getClientRects().length&&!el.closest("[hidden],.hidden,.plugin-surface-hidden");
  const all=(s,base=document)=>[...base.querySelectorAll(s)].filter(visible);
  const one=(s,base)=>all(s,base)[0];
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const wait=async(fn,msg)=>{
    for(let n=0;n<205;n++){const value=fn();if(value)return value;await pause(100);}
    throw Error("Missing "+action+" "+msg+" "+all(".plugin-manager-preview,.tool-detail,.toast,[role=alert]").map(el=>el.innerText).join(" ").slice(-570));
  };
  const ok=(test,name)=>{if(!test)throw Error("Unexpected "+action+" "+name);};
  const button=(root,rx)=>all(root+" button:enabled:not([aria-disabled=true])").find(el=>rx.test(el.innerText.trim()));
  const pick=async(s,rx)=>(await wait(()=>button(s,rx),String(rx))).click();
  const preview=".plugin-manager-preview";
  const dir=".manual-tool-directory-list";
  const card=title=>all(dir+" article").find(el=>one("h2",el)?.textContent===title);
  const favorite=title=>card(title)?.querySelector("button[aria-pressed]");
  const incoming=()=>all(preview).find(el=>el.querySelector("code")?.textContent===receipt.pluginId);
  const openTools=async()=>{
    const tools=await wait(()=>one('button[data-plugin-id="core.tools"]:enabled'),"tools");
    if(document.body.dataset.activePlugin!=="core.tools")tools.click();
    await wait(()=>document.body.dataset.activePlugin==="core.tools","active");
    const back=await wait(()=>one('button[data-open-tool-id=""]'),"directory tab");
    if(back.getAttribute("aria-pressed")!=="true")back.click();
    await wait(()=>one(dir+" .tool-center-grid[aria-busy=false]"),"loaded");
    const view=all(dir+" > fieldset:first-of-type > button[aria-pressed]")[0];
    if(view&&view.getAttribute("aria-pressed")!=="true")view.click();
    await pause(450);
  };
  if(action.startsWith("pick")){
    if(!one(".plugin-manager-actions"))await pick(".tool-center-header",/^(管理插件|Manage plugins)$/);
    const launcher=await wait(()=>button(".plugin-manager-actions",/^(安装签名插件包|Install signed package)$/),"signed tool");
    launcher.click();
    const version=Number(action.at(-1));
    if(version===3){
      await wait(()=>launcher.getAttribute("aria-busy")==="true"||launcher.disabled,"selecting");
      await wait(()=>!launcher.disabled&&launcher.getAttribute("aria-busy")!=="true","cancel/error");
      await pause(350);
      ok(!incoming(),"duplicate manifest must not have review");
      const flash=all("[role=alert],.toast,[role=status]").map(el=>el.innerText).filter(x=>x);
      ok(flash.some(msg=>msg.includes("Duplicate capabilities contribution sample.echo")),"expected rejection missing");
      return {rejected:true,flash:flash.join(" ").slice(0,210)};
    }
    const pane=await wait(incoming,"review");
    ok(pane.innerText.includes("Studio Upgrade Demo · "+version+".0.0")&&pane.innerText.includes(receipt.fingerprint),"signature or version");
    if(version===2){
      const section=await wait(()=>one(".plugin-upgrade"),"upgrade diff");
      await wait(()=>all("li .ui-badge",section).length===4,"both favorite and quick entry badges");
      const row=id=>all("li",section).find(n=>one("code",n)?.innerText===id);
      const rename=row("sample.echo"),removed=row("sample.previous"),added=row("sample.next");
      ok(rename?.innerText.includes("Studio Original → Studio Renamed")&&removed?.innerText.includes("Studio Retired")&&added?.innerText.includes("Studio Replacement"),"change set");
      ok(all(".ui-badge",rename).length===2&&all(".ui-badge",removed).length===2&&all(".ui-badge",added).length===0,"impacted entries");
      ok(row("pi.tools.register")?.innerText.includes("Test new permission 1613"),"new permission not listed");
      section.scrollIntoView({block:"center"});
      return {review:section.innerText};
    }
    return {version};
  }
  if(action==="cancel"){
    await pick(preview,/^(取消|Cancel)$/);
    await wait(()=>!incoming(),"preview dismissed");
    await openTools();
    return true;
  }
  if(action==="button"){
    const current=incoming();
    ok(current&&current.innerText.includes(receipt.fingerprint),"only our test signer");
    const target=await wait(()=>button(preview,/^(安装已核对签名包|Install reviewed signed package)$/),"install button");
    target.scrollIntoView({block:"center"});
    await pause(250);
    const r=target.getBoundingClientRect();
    const x=Math.floor(r.x+r.width/2),y=Math.floor(r.y+r.height/2);
    ok(target.contains(document.elementFromPoint(x,y)),"wrong control");
    return {x,y};
  }
  if(action==="install2"){
    const open=await wait(()=>button(preview,/^(打开工具中心|Open Tool Center)$/),"upgrade ready");
    const receiptView=open.closest(preview);
    ok(receiptView.innerText.includes("Studio Renamed")&&receiptView.innerText.includes("Studio Replacement"),"receipt labels");
    const installed=await wait(()=>all(".plugin-manager-card").find(el=>el.querySelector("code")?.textContent===receipt.pluginId&&el.querySelector('[data-plugin-version="2.0.0"]')),"v2 installed");
    const permissions=all(".plugin-manager-permission",installed);
    const option=permissions.find(el=>el.querySelector("span")?.innerText==="pi.tools.register");
    const control=option?.querySelector("button");
    ok(permissions.length===1&&control?.getAttribute("aria-pressed")==="false","optional grant was inherited");
    option.scrollIntoView({block:"center"});
    return {fields:1,automaticGrants:0,permission:option.innerText};
  }
  if(action.startsWith("install")){
    const activate=await wait(()=>button(preview,/^(启用插件|Enable plugin)$/),"install receipt");
    const setup=activate.closest(preview);
    const fields=all("input[type=checkbox]",setup);
    ok(setup.innerText.includes("Studio Upgrade Demo"),"unexpected plugin");
    if(fields.some(b=>b.disabled||b.checked))throw Error("New permission inherited");
    setup.scrollIntoView({block:"center"});
    return {fields:fields.length,automaticGrants:fields.filter(b=>b.checked).length};
  }
  if(action==="activate"){
    if(!button(preview,/^(打开工具中心|Open Tool Center)$/))await pick(preview,/^(启用插件|Enable plugin)$/);
    await pick(preview,/^(打开工具中心|Open Tool Center)$/);
    await wait(()=>document.body.dataset.activePlugin==="core.tools","tool center");
    const active=one("button[data-open-tool-id][aria-pressed=true]");
    if(active?.dataset.openToolId){
      const original=one(".tool-detail form textarea");
      ok(original?.value==="v1-runRejected1","unexpected tab or retained input");
      active.closest(".tool-open-tab").querySelector(".tool-tab-close").click();
      const discard=await wait(()=>one("dialog[open] button.ui-button--danger:enabled"),"discard test input");
      discard.click();
      await wait(()=>!active.isConnected&&!one("dialog[open]"),"test input closed");
    }
    await openTools();
    return true;
  }
  if(action==="favorite"){
    await openTools();
    for(const label of ["Studio Original","Studio Retired"]){
      const fav=await wait(()=>favorite(label)?.matches(":enabled")&&favorite(label),"star "+label);
      ok(fav.getAttribute("aria-pressed")==="false","unexpected prior");
      fav.click();
      await wait(()=>favorite(label)?.getAttribute("aria-pressed")==="true","saved "+label);
      await pause(220);
    }
    return true;
  }
  if(action.startsWith("run")){
    await openTools();
    const version=Number(action.at(-1)),title=version===1?"Studio Original":"Studio Renamed";
    const row=await wait(()=>card(title),"tool "+title);
    ok(favorite(title)?.getAttribute("aria-pressed")==="true","favorite removed");
    if(version===2)ok(!card("Studio Retired")&&card("Studio Replacement"),"retired or added incorrect");
    const primary=row.querySelector("button[data-directory-tool]");
    primary.click();
    if(version===2){
      await pause(380);
      const reload=button(".tool-detail",/Reload tool details|重新加载工具详情/);
      if(reload)reload.click();
    }
    const editor=await wait(()=>one(".tool-detail h2")?.textContent===title&&one(".tool-detail form textarea:enabled"),"editor");
    const text="v"+version+"-"+action;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(editor,text);
    editor.dispatchEvent(new Event("input",{bubbles:true}));
    await pause(180);
    ok(editor.value===text,"edited value");
    (await wait(()=>one(".tool-detail form button[type=submit]:enabled"),"run")).click();
    const detail=editor.closest(".tool-detail");
    const output=await wait(()=>{
      const report=detail.querySelector("div.tool-call-diagnostics textarea[readonly]")?.value;
      if(report)throw Error("Worker did not return "+report.slice(0,650));
      const raw=detail.querySelector("textarea[data-tool-result]")?.value;
      return raw?.includes(text)&&raw;
    },"worker output");
    const result=JSON.parse(output);
    ok(result.version===version&&result.call.pluginId===receipt.pluginId&&result.call.capabilityId==="sample.echo"&&result.call.input.text===text,"worker identity or version");
    return {title,version};
  }
  throw Error("Unknown action "+action);
}
export async function upgrade({evaluate,capture,phase,root,command}){
  const receipt=JSON.parse(await readFile(join(root,"receipt.json"),"utf8"));
  assert.equal(receipt.pluginId,"com.example.studio-upgrade");
  assert.match(receipt.fingerprint,/^[0-9a-f]{64}$/);
  const outcomes={phase,...receipt,steps:[],tray:[]};
  const tray=async stage=>{
    await new Promise(resolve=>setTimeout(resolve,650));
    await writeFile(join(root,stage+".request"),stage,{flag:"wx"});
    for(let i=0;i<200;i++){
      try{
        const proof=JSON.parse(await readFile(join(root,stage+".json"),"utf8"));
        console.log("Upgrade tray",JSON.stringify(proof));
        assert.equal(proof.stage,stage);
        assert.equal(proof.status,"clicked");
        assert.equal(proof.focused,true);
        outcomes.tray.push(proof);
        return;
      }catch(error){if(error.code!=="ENOENT")throw error;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("Missing Studio tray receipt "+stage);
  };
  for (const [idx,action] of ["pick1","install","activate","favorite","runBaseline1","pick2","cancel","runCancel1","pick3","runRejected1","pick2","install2","activate","runFinal2"].entries()){
    if(action.startsWith("install")){
      const pos=await evaluate(interact,"button",receipt);
      for(const type of ["mouseMoved","mousePressed","mouseReleased"])await command("Input.dispatchMouseEvent",{type,...pos,button:"left",clickCount:1});
    }
    const observation=await evaluate(interact,action,receipt);
    if(action.startsWith("install")) assert.equal(observation.fields,idx===1?0:1);
    outcomes.steps.push({action,observation});
    if(action==="runBaseline1")await tray("original-a");
    if(action==="runRejected1")await tray("retained-a");
    if(action==="runFinal2")await tray("renamed-r");
    console.log("Upgrade",action,observation);
    if(action!=="activate")await capture(idx+"-"+action);
  }
  assert.equal(outcomes.tray.length,3);
  return outcomes;
}
