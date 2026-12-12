import { localOrigin,selectInstalledShell } from "../../../scripts/verify-windows-installed-shell.mjs";
import { setTimeout as delay } from "node:timers/promises";

// Read only the visible DOM of the approved child frame. No SDK calls, postMessage, storage, or Host access.
async function readVisibleLedger(key){
  const wait=async(check,label)=>{
    const until=Date.now()+9000;
    do{ if(check())return; await new Promise(r=>setTimeout(r,75)) }while(Date.now()<until);
    throw Error(label);
  };
  try{
    if(location.href!=="about:srcdoc"||window.top===window)return {error:"unexpected ledger document"};
    const byId=id=>document.getElementById(id);
    const visible=element=>!!element?.getClientRects().length&&getComputedStyle(element).visibility!=="hidden";
    await wait(()=>visible(byId("accounts"))&&visible(byId("refresh"))&&!byId("accounts").disabled&&byId("accounts").length===3,"ledger accounts missing");
    const picker=byId("accounts");
    const accountNames=["同名模拟账户","同名模拟账户","独立账户-"+key];
    const ids=[1,5,9].map(n=>key+"-"+n);
    if(ids.some((id,i)=>![...picker.options].some(o=>o.value===id&&o.text===accountNames[i])))return {error:"ledger does not match approved sample"};
    let matched=0;
    for(let i=0;i<3;i++){
      if(i!==0 || picker.value!==ids[i]){
        picker.value=ids[i];
        picker.dispatchEvent(new Event("change",{bubbles:true}));
      }
      if(i===0)byId("refresh").click();
      await wait(()=>!picker.disabled&&!byId("refresh").disabled&&picker.value===ids[i]&&visible(byId("status"))&&
        byId("status").textContent.trim()===[accountNames[i],9991+i,"CNY"].join(" · "),"ledger account did not resolve");
      const heads=[...byId("detail").querySelectorAll("h2")];
      const lists=[...byId("detail").querySelectorAll("ul")];
      if(heads.length!==2||!["委托","Orders"].includes(heads[0].textContent)||!["成交","Fills"].includes(heads[1].textContent)||lists.length!==2)
        return {error:"orders and fills sections not visible"};
      const symbol="SYN-"+key+"-"+(i+1);
      const expected=[
        [[symbol,"buy",1,"limit","filled",20,"2026-12-01T08:00:00.000Z"],[symbol,"buy",2,"limit","pending",8,"2026-12-01T08:00:00.000Z"]],
        [[symbol,"buy",1,10,0,"2026-12-01T08:01:00.000Z"]]
      ];
      for(const [index,rows] of expected.entries()){
        const actual=[...lists[index].querySelectorAll("li")];
        if(rows.length!==actual.length||rows.some((r,j)=>!visible(actual[j])||actual[j].textContent!==r.join(" · ")))
          return {error:"order or fill mismatch"};
      }
      matched++;
    }
    return {selections:matched,matchedDistinctIds:true,matchingOrders:6,matchingFills:3,explicitRefresh:true};
  }catch(e){return {error:["ledger accounts missing","ledger account did not resolve"].includes(e.message)?e.message:"ledger UI unavailable"}}
}

async function attach(url){
  const socket=new WebSocket(url);
  const pending=new Map(),contexts=new Map();
  let sequence=0;
  const stop=()=>{
    for(const p of pending.values()){clearTimeout(p.timeout);p.reject(Error("Ledger WebView connection stopped"))}
    pending.clear();
  };
  socket.addEventListener("close",stop);
  socket.addEventListener("error",stop);
  socket.addEventListener("message",({data})=>{
    const msg=JSON.parse(data);
    if(msg.method==="Runtime.executionContextCreated"){
      const {id,auxData}=msg.params.context;
      if(auxData?.isDefault)contexts.set(auxData.frameId,id);
    }
    const p=pending.get(msg.id);
    if(!p)return;
    clearTimeout(p.timeout);pending.delete(msg.id);
    if(msg.error)p.reject(Error("Ledger UI inspection command failed: "+p.method));
    else p.resolve(msg.result);
  });
  try{
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error("Ledger WebView connect timeout")),5000);
      socket.addEventListener("open",()=>{clearTimeout(timeout);resolve()},{once:true});
      socket.addEventListener("error",()=>{clearTimeout(timeout);reject(Error("Ledger WebView unavailable"))},{once:true});
    });
  }catch(e){socket.close();throw e}
  return {
    contexts,close(){socket.close()},
    send(method,params={}){
      return new Promise((resolve,reject)=>{
        const id=++sequence;
        const timeout=setTimeout(()=>{pending.delete(id);reject(Error("Ledger UI command timeout: "+method))},41000);
        pending.set(id,{resolve,reject,timeout,method});
        socket.send(JSON.stringify({method,id,params}));
      });
    }
  };
}
export async function inspectFinanceLedgerFrame(debugUrl,hostUrl,key) {
  const debug=localOrigin(debugUrl),host=localOrigin(hostUrl);
  if(debug.origin===host.origin||!["A","B"].includes(key))throw Error("Unexpected private ledger scope");
  const targets=async()=>{
    const reply=await fetch(new URL("json/list",debug),{redirect:"error",signal:AbortSignal.timeout(2500)});
    if(!reply.ok)throw Error("Private WebView discovery failed");
    return reply.json();
  };
  const endpoint=await selectWorkspace(debug,host,false);
  if(!endpoint)throw Error("Original Finance window unavailable");
  const page=await attach(endpoint);
  let child;
  try{
    const expression='location.origin==='+JSON.stringify(host.origin)+' && document.body.dataset.activePlugin==="com.zicode.finance" && document.querySelector(\'[data-finance-view="paper"] .finance-independent-ledger iframe.plugin-view-frame[sandbox="allow-scripts"]\')';
    const handle=await page.send("Runtime.evaluate",{expression});
    if(!handle.result.objectId)throw Error("No approved Finance View frame");
    const {node}=await page.send("DOM.describeNode",{objectId:handle.result.objectId,depth:0});
    const frameId=node.frameId??node.contentDocument?.frameId;
    if(node.nodeName!=="IFRAME"||!frameId)throw Error("Finance frame identity unavailable");
    await page.send("Runtime.enable");
    for(let i=0;i<30&&!page.contexts.has(frameId);i++){
      const found=(await targets()).filter(t=>t.type==="iframe"&&t.id===frameId&&t.url==="about:srcdoc");
      if(found.length===1&&found[0].webSocketDebuggerUrl){
        const socket=new URL(found[0].webSocketDebuggerUrl);
        if(socket.protocol!=="ws:"||socket.host!==debug.host||socket.username||socket.password||socket.search||socket.hash||
          socket.pathname!=="/devtools/page/"+frameId)throw Error("Untrusted private frame endpoint");
        child=await attach(socket);break;
      }
      await delay(100);
    }
    const contextId=page.contexts.get(frameId);
    if(!child&&contextId===undefined)throw Error("No matching Finance document context");
    const result=await (child??page).send("Runtime.evaluate",{
      ...(child?{}:{contextId}),expression:"("+readVisibleLedger+")("+JSON.stringify(key)+")",returnByValue:true,awaitPromise:true
    });
    const value=result.result?.value;
    if(result.exceptionDetails||!value||value.error||value.selections!==3)throw Error(value?.error??"Finance ledger UI did not complete");
    value.screenshot=await captureLedgerEvidence(page,key,"authorized",host.origin);
    return value;
  }finally{child?.close();page.close()}
}

import {writeFileSync} from "node:fs";
import {createHash} from "node:crypto";
async function captureLedgerEvidence(page,key,stage,origin){
  const expression='location.origin==='+JSON.stringify(origin)+' && document.body.dataset.activePlugin==="com.zicode.finance" && Boolean(document.querySelector(\'[data-finance-view="paper"]\'))';
  const active=await page.send("Runtime.evaluate",{expression,returnByValue:true});
  if(active.result?.value!==true)throw Error("Finance screen scope changed");
  const result=await page.send("Page.captureScreenshot",{format:"png",fromSurface:true,captureBeyondViewport:false});
  const bytes=Buffer.from(result.data,"base64");
  if(bytes.subarray(0,8).toString("hex")!=="89504e470d0a1a0a")throw Error("Unexpected screenshot format");
  const digest=createHash("sha256").update(bytes).digest("hex");
  const name="finance-"+key+"-"+stage+"-"+digest.slice(0,12)+".png";
  try { writeFileSync(new URL(name,import.meta.url),bytes,{flag:"wx"}); }
  catch(e){if(e.code!=="EEXIST")throw e}
  return {name,sha256:digest,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};
}
export async function captureLedgerOverview(debugUrl,hostUrl,key,phase){
 const debug=localOrigin(debugUrl),host=localOrigin(hostUrl);
 if(debug.origin===host.origin||!["A","B"].includes(key)||!["assign","reopen","verify","view","view-disable","view-revoke","view-uninstall"].includes(phase))throw Error("Unexpected capture scope");
 const page=await attach(await selectWorkspace(debug,host,false));
 try{return await captureLedgerEvidence(page,key,phase,host.origin)}finally{page.close()}
}


// Ignore startup surfaces. Opening Finance may create a second workspace. Only
// issue actions in one positively identified workspace on the owned QA port.
async function selectWorkspace(debug,host,initial){
  const deadline=Date.now()+22000;
  let last=[];
  while(Date.now()<deadline){
    const reply=await fetch(new URL("json/list",debug),{redirect:"error",signal:AbortSignal.timeout(2500)});
    if(!reply.ok)throw Error("No owned Finance workspace");
    const pages=[], targets=await reply.json();
    for(const target of targets){
      const address=selectInstalledShell([target],host,debug);
      if(!address)continue;
      const page=await attach(address);
      try{
        const expression='location.origin==='+JSON.stringify(host.origin)+' && (()=>{const t=window.__picotNative?.target;if(!t?.workspaceId||!document.querySelector(\'button[data-plugin-id="core.tools"]\'))return "loading";return t.sceneId==="finance"?"finance":t.sceneId==="programming"?"programming":"other"})()';
        const info=await page.send("Runtime.evaluate",{expression,returnByValue:true});
        pages.push({address,scene:info.result?.value});
      }finally{page.close()}
    }
    last=pages.map(p=>p.scene);
    const matches=pages.filter(p=>p.scene==="finance");
    if(matches.length===1)return matches[0].address;
    if(!matches.length&&initial){
      const regular=pages.filter(p=>p.scene==="programming");
      if(regular.length===1)return regular[0].address;
    }
    await delay(250);
  }
  throw Error("Expected exactly one owned Finance workspace: "+JSON.stringify(last));
}
export async function inspectFinanceWorkspace(debugUrl,hostUrl,probe,step,...args){
  const debug=localOrigin(debugUrl),host=localOrigin(hostUrl);
  if(debug.origin===host.origin)throw Error("Unexpected QA port");
  const endpoint=await selectWorkspace(debug,host,step==="enter");
  const page=await attach(endpoint);
  try{
    const expression='location.origin==='+JSON.stringify(host.origin)+' && ('+probe+')(...'+JSON.stringify([step,...args])+')';
    const result=await page.send("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
    const observed=result.result?.value;
    if(result.exceptionDetails||!observed||observed.error)throw Error(observed?.error??"Finance workspace evaluation failed: "+step);
    return observed;
  }finally{page.close()}
}
