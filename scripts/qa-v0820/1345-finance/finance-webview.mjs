import { createHash } from "node:crypto";
import { lstatSync,readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { inspectFinanceWorkspace } from "./finance-frame.mjs";

const area=fileURLToPath(new URL("./", import.meta.url));
const digests={ A:"d48fb741db2de7ec3f4673dae54f1e0e3dfbb0e701fce30781601347d259d7ed", B:"8be237874e76f74ba1c9fa76c0885cd118db02b6366a664b1d9e702ad9321641" };
function validate(key) {
  const profile=join(area,"profile-"+key);
  function file(...parts){
    let current=profile;
    for(const part of parts){
      if(!lstatSync(current).isDirectory()) throw Error("Unexpected link or directory in QA profile");
      current=join(current,part);
    }
    const stat=lstatSync(current);
    if(!stat.isFile() || stat.nlink!==1 || stat.size>32768) throw Error("Unexpected QA input");
    return readFileSync(current);
  }
  if(file("profile.json").toString().trim()!=='{"schemaVersion":1,"kind":"zicode-isolated-desktop"}') throw Error("Unexpected QA profile");
  const data=file("system","scenes","eab762a03fd979a04cc4706e6536d382","agent","finance","paper-accounts.json");
  const sha256=createHash("sha256").update(data).digest("hex");
  if(sha256!==digests[key]) throw Error("Unexpected synthetic ledger bytes");
  const accounts=Object.values(JSON.parse(data).accounts);
  if(accounts.length!==3 || !accounts.every((account,i)=>account.id===key+"-"+(1+i*4) && account.orders.length===2 &&
    account.orders[0].status==="filled" && account.orders[1].status==="pending" && account.fills.length===1 &&
    account.orders[0].fillId===account.fills[0].id && account.fills[0].symbol==="SYN-"+key+"-"+(1+i)))
    throw Error("Unexpected synthetic ledger");
  return {sha256,accounts:3,orders:6,fills:3};
}

// Use the visible controls for ownership and review. Simulate a second
// administrator window via the normal plugin gateway while the view is open.
async function financeProbe(step,key,phase) {
  const visible=e=>Boolean(e?.getClientRects().length && !e.closest("[hidden],.hidden,.plugin-surface-hidden") && getComputedStyle(e).visibility!=="hidden");
  const select=(s,root=document)=>[...root.querySelectorAll(s)].filter(visible);
  const first=(s,root)=>select(s,root)[0];
  const text=e=>e?.textContent.trim();
  const button=(root,...labels)=>root && select("button",root).find(b=>labels.includes(text(b))&&!b.disabled);
  const fail=code=>{throw Error("Finance QA "+code)};
  const wait=async(check,code,ms=12000)=>{
    const until=Date.now()+ms;
    do{ const result=check(); if(result)return result; await new Promise(resolve=>setTimeout(resolve,70)); }while(Date.now()<until);
    fail(code);
  };
  const click=e=>{ if(!visible(e)||e.disabled) fail("control unavailable"); e.scrollIntoView({block:"center"});e.click() };
  const active=()=>document.body.dataset.activePlugin==="com.zicode.finance";
  const paper=()=>first('.finance-plugin-main [data-finance-view="paper"]')||first('[data-finance-view="paper"]');
  const guard=()=>first(".finance-scene-guard");
  const paperShortcut=()=>button(first(".finance-quickstart"),"Track results in a paper account.","用模拟账户跟踪结果。")||
    select("button.finance-nav-item").find(b=>!b.disabled&&["Paper trading","模拟交易"].includes(text(b)));
  const current=()=>active() && (paper()||paperShortcut()||guard());
  const openApp=async()=>{
    if(current()) return "active";
    const tools=await wait(()=>first('button[data-plugin-id="core.tools"]:not(:disabled)')||current(),"missing Tools activity");
    if(current())return "active";
    if(document.body.dataset.activePlugin!=="core.tools")click(tools);
    const extra=await wait(()=>first("details.tool-center-extras"),"missing More apps");
    if(!extra.open)click(first("summary",extra));
    const input=await wait(()=>first("#tool-center-search",extra),"missing application search");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"com.zicode.finance");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    const card=await wait(()=>select("article.tool-center-card",extra).find(c=>["金融","Finance"].includes(text(first("h2",c)))),"no enabled Finance application");
    const open=button(card,"Open","打开");
    if(!open)fail("Finance disabled in plugin manager");
    click(open);
    await wait(current,"Finance workspace did not open");
    return "tools-more-apps";
  };
  const ownership=()=>paper() && select("section.finance-ledger-ownership",paper()).find(s=>first("h3",s));
  const section=()=> {
    const root=ownership();
    if(!root||root.getAttribute("aria-busy")!=="false") return null;
    const error=first('[role="alert"]',root);
    if(error)fail(/Pi/.test(text(error))?"permission required: com.zicode.finance pi.runtime.read":"ownership status request failed");
    return root;
  };
  const status=()=>{
    const root=section(); if(!root)return null;
    const message=text(first(":scope > p",root));
    if(["The legacy simulation ledger has no confirmed workspace.","旧模拟账本还没有确认归属。"].includes(message))return "unassigned";
    if(["This workspace is the confirmed owner.","账本已确认归属此工作区。"].includes(message))return "assigned";
    if(message)fail("unexpected owner, missing ledger or changed ledger");
    return null;
  };
  const accounts=()=>{
    const rows=paper() && select(".finance-paper-account",paper());
    if(!rows?.length)return false;
    if(rows.length!==3)fail("unexpected account count");
    for(let i=0;i<3;i++){
      const row=rows.find(r=>text(first("code",r))===key+"-"+(i*4+1));
      const amount=new Intl.NumberFormat().format(9991+i);
      if(!row||text(first("strong",row))!==(i===2?"独立账户-"+key:"同名模拟账户")||
        !text(first("span",row))?.includes(amount))fail("synthetic profile or account mismatch");
    }
    return true;
  };
  const track=[];
  const refresh=async expected=>{
    const root=await wait(section,"ownership panel unavailable");
    const refresh=button(root,"Refresh","刷新");
    if(!refresh) fail("ownership refresh unavailable");
    click(refresh);
    await new Promise(resolve=>setTimeout(resolve,100));
    await wait(()=>status()===expected,"unexpected ownership after refresh");
    if(!accounts())fail("original accounts not visible");
    track.push("refresh-"+expected);
  };
  const review=async(kind,approve)=>{
    if(!accounts())fail("original accounts not visible");
    const assigning=kind==="assign", previous=assigning?"unassigned":"assigned";
    if(status()!==previous)fail("review initial status mismatch");
    click(assigning?button(section(),"Review ledger ownership","查看归属范围"):button(section(),"Clear ownership","清除归属"));
    const dialog=await wait(()=>section()&&first(".finance-ledger-ownership-review",section()),"review unavailable");
    if(text(first("strong",dialog))!=="system")fail("review workspace is not isolated default system");
    const confirm=assigning?button(dialog,"Confirm ownership","确认归属"):button(dialog,"Confirm clearing ownership","确认清除归属");
    const cancel=button(dialog,"Cancel","取消");
    if(!confirm || !cancel || !accounts() || status()!==previous)fail("unexpected ownership preview");
    track.push("review-"+kind);
    click(approve?confirm:cancel);
    const expected=approve?(assigning?"assigned":"unassigned"):previous;
    await wait(()=>section()&&!first(".finance-ledger-ownership-review",section())&&status()===expected,"ownership action failed");
    track.push((approve?"confirmed-":"cancelled-")+kind);
    await refresh(expected);
  };
  try{
    if(step==="enter"){
      const entry=await openApp();
      if(guard()){
        const launch=await wait(()=>button(guard(),"Open Finance Workbench","打开金融工作台"),"Finance session launch unavailable");
        // Tauri can navigate the entire document. Finish this probe before activating the session.
        setTimeout(()=>launch.click(),150);
        return {entry,launch:true};
      }
      return {entry,launch:false};
    }
    if(step==="paper"){
      await wait(()=>document.readyState!=="loading"&&first('button[data-plugin-id="core.tools"]'),"Finance workspace not ready",17000);
      if(!current())await openApp();
      const control=await wait(()=>{
        if(first('.finance-scene-guard [role="alert"]'))fail("dedicated session could not open");
        return active() && (paper()||paperShortcut());
      },"dedicated Finance session not active",18000);
      if(!paper())click(control);
      await wait(paper,"paper trading not visible");
      return {paper:true};
    }
    if(!active()||!paper())fail("paper trading no longer active");
    const areaView=()=>paper() && select("section.finance-ledger-ownership",paper()).find(s=>["Read-only Simulation Ledger","只读模拟账本"].includes(s.getAttribute("aria-label")));
    const frame=()=>paper()?.querySelector(".finance-independent-ledger iframe.plugin-view-frame");
    const viewButton=()=>button(areaView(),"Open read-only ledger","打开只读账本");
    const revoke=()=>button(areaView(),"Revoke access and return","撤销访问并返回");
    const sessionReview=async approved=>{
      if(status()!=="assigned"||!accounts()||frame())fail("expected assigned synthetic fallback");
      if(!viewButton())fail("reviewed independent package or storage.plugin permission missing");
      click(viewButton());
      const confirm=await wait(()=>{
        if(areaView()&&first('[role="status"]',areaView()))fail("session review declined or package unavailable");
        return button(areaView(),"Allow this session","允许本次会话");
      },"session approval preview missing");
      const review=areaView();
      if(!first("p",review)||!["Allow read-only access to simulated accounts, orders and fills in this Finance session.","允许在本次财务会话中查阅模拟账户、委托和成交。"].some(label=>text(first("p",review)).startsWith(label))||
        text(first("p strong",review))!=="system"||!accounts()||status()!=="assigned"||frame())fail("unexpected session review or scope");
      const cancel=button(review,"Cancel","取消");
      if(!cancel)fail("missing cancel");
      click(approved?confirm:cancel);
      if(!approved){
        await wait(()=>viewButton()&&!frame()&&accounts(),"cancel failed to restore original accounts");
        track.push("session-preview-cancelled");
      }else{
        await wait(()=>revoke()&&visible(frame())&&frame().getAttribute("sandbox")==="allow-scripts"&&
          !paper().querySelector(".finance-paper-account"),"approved session view missing");
        frame().scrollIntoView({block:"center"});
        track.push("approved-session-visible");
      }
    };
    if(step==="invalidate"){
      if(!["view-disable","view-revoke","view-uninstall"].includes(phase)||status()!=="assigned"||
          !visible(frame())||!revoke()||window.__picotNative.target.sceneId!=="finance")fail("invalid live view scope");
      const previous=frame();
      const {PluginHostGateway}=await import(new URL("/native/plugins/plugin-host-gateway.js",location.origin).href);
      const api=new PluginHostGateway({fetchImpl:window.__zicodeHostFetch});
      const pluginId="com.zicode.finance.ledger";
      const find=async()=> (await api.list("finance")).plugins.find(p=>p.id===pluginId);
      const before=await find();
      if(!before?.enabled||before.origin!=="developer"||before.version!=="0.1.0"||
        before.permissionGrants["storage.plugin"]!==true)fail("unexpected ledger package");
      if(phase==="view-disable")await api.setEnabled("finance",pluginId,false);
      else if(phase==="view-revoke")await api.setPermission("finance",pluginId,"storage.plugin",false);
      else await api.uninstall(pluginId);
      const after=await find();
      if(phase==="view-uninstall"?!!after:after?.enabled!==false)fail("plugin state unchanged");
      if(phase==="view-revoke" && after.permissionGrants["storage.plugin"]!==false)fail("storage permission retained");
      track.push(phase+"-accepted");
      await wait(()=>!previous.isConnected&&!frame()&&!revoke()&&accounts(),"live view did not return to original accounts",18000);
      await refresh("assigned");
      return {track,originalRestored:true,iframeRemoved:true,pluginDisabled:after?.enabled===false,
        storageRevoked:phase==="view-revoke",pluginRemoved:!after};
    }
    if(step==="revoke"){
      if(phase!=="view"||status()!=="assigned")fail("unexpected grant cleanup scope");
      const previouslyMounted=frame();
      if(!revoke())fail("could not confirm explicit session revocation");
      click(revoke());
      await wait(()=>!previouslyMounted?.isConnected&&!frame()&&viewButton()&&accounts(),"revoke did not restore original accounts");
      track.push("revoked-iframe-removed");
      await sessionReview(false);
      await refresh("assigned");
      return {track,originalRestored:true,iframeRemoved:true,requiresNewConfirmation:true};
    }
    if(step==="ledger"){
      const pane=await wait(()=>ownership()?.getAttribute("aria-busy")==="false"&&ownership(),"ownership load timed out");
      if(first('[role="alert"]',pane)){
        const {sceneId,workspaceId,sessionId,instanceId}=window.__picotNative.target;
        if(sceneId!=="finance"||!workspaceId||!sessionId||!instanceId)fail("missing Finance runtime target");
        const diagnose=async()=>{
          const res=await window.__zicodeHostFetch("/v2/finance/legacy-ledger-ownership",{
            method:"POST",headers:{"content-type":"application/json"},
            body:JSON.stringify({target:{sceneId,workspaceId,sessionId,instanceId},command:{action:"status"}})
          });
          const body=await res.json().catch(()=>({}));
          const code=body.error?.code??body.status??"unknown";
          const safe=/^(finance_owner_[a-z_]+|assigned|unassigned|noLedger|reviewRequired|otherWorkspace)$/.test(code)?code:"unknown";
          return "status-"+res.status+"-"+safe+"-accounts-"+select(".finance-paper-account",paper()).length;
        };
        track.push("initial-error",await diagnose());
        await new Promise(resolve=>setTimeout(resolve,2200));
        const refresh=button(ownership(),"Refresh","刷新");
        if(!refresh)fail("initial load missing refresh button");
        click(refresh);
        await new Promise(resolve=>setTimeout(resolve,300));
        await wait(()=>ownership()?.getAttribute("aria-busy")==="false","status refresh did not settle");
        track.push("after-refresh",await diagnose());
      }
    }
    const initial=await wait(status,"ownership status missing");
    await wait(accounts,"simulated accounts unavailable: check local Pi session",20000);
    track.push("three-accounts-matched");
    if(step==="grant"){
      if(!["view","view-disable","view-revoke","view-uninstall"].includes(phase)||initial!=="assigned")fail("unexpected grant scope");
      await sessionReview(false);
      await sessionReview(true);
      return {track};
    }
    if(phase==="assign"){
      await review("assign",false);
      await review("assign",true);
    }else if(phase==="reopen"){
      await refresh("assigned");
      await review("clear",false);
      await review("clear",true);
      await review("assign",true);
    }else if(phase==="verify"){
      await refresh("assigned");
    }
    const final=status();
    if(!accounts()||!final||(phase!=="inspect"&&final!=="assigned"))fail("final UI mismatch");
    section().scrollIntoView({block:"center"});
    return {initial,final,track,accountRows:3,matchedDistinctIds:true,matchedBalances:true,independentEntry:!!button(paper(),"Open read-only ledger","打开只读账本")};
  }catch(e){return {error:(e.message?.startsWith("Finance QA ")?e.message:"Finance QA unexpected DOM state")+" ["+step+" "+track.join(",")+"]"}}
}

async function main(){
  const [debug,host,key,phase]=process.argv.slice(2);
  if(process.argv.length!==6 || !["A","B"].includes(key) || !["inspect","assign","reopen","verify","view","view-disable","view-revoke","view-uninstall"].includes(phase))
    throw Error("Unexpected Finance QA profile or phase");
  const before=validate(key);
  const inspect=step=>inspectFinanceWorkspace(debug,host,financeProbe,step,key,phase);
  const entry=await inspect("enter");
  if(entry.launch)await delay(1400);
  let paper;
  try {paper=await inspect("paper")}
  catch(e){
    if(!entry.launch||!/^Installed Studio (debugger closed|shell evaluation failed)/.test(e.message))throw e;
    await delay(750);paper=await inspect("paper");
  }
  validate(key);
  let observed;
  try{observed=await inspect("ledger")}
  catch(e){
    validate(key);
    await (await import("./finance-frame.mjs")).captureLedgerOverview(debug,host,key,phase).catch(()=>{});
    throw e;
  }
  let session;
  if(phase==="verify" && observed.independentEntry)throw Error("Disabled or removed ledger still available after restart");
  if(phase.startsWith("view")){
    if(!observed.independentEntry)throw Error("Finance QA missing reviewed enabled ledger package with storage.plugin");
    const {inspectFinanceLedgerFrame}=await import("./finance-frame.mjs");
    validate(key);
    session={grant:await inspect("grant")};
    try{
      session.view=await inspectFinanceLedgerFrame(debug,host,key);
      session.cleanup=await inspect(phase==="view"?"revoke":"invalidate");
    }catch(error){
      await (await import("./finance-frame.mjs")).captureLedgerOverview(debug,host,key,phase).catch(()=>{});
      if(phase==="view")await inspect("revoke").catch(()=>{});
      throw error;
    }
  }
  const after=validate(key);
  const screenshot=phase==="inspect"?undefined:await (await import("./finance-frame.mjs")).captureLedgerOverview(debug,host,key,phase);
  console.log(JSON.stringify({key,phase,entry,paper,observed,screenshot,ledgerFile:after,unchanged:before.sha256===after.sha256,session,historyEvidence:session?"authorized session view and isolated file":"isolated file only"}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
