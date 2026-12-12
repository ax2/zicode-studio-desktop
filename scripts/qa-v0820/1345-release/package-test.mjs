import { strict as assert } from "node:assert";
import { readFileSync as read, lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { inspectInstalledShell } from "../../../scripts/verify-windows-installed-shell.mjs";

const [debug,host,id,phase]=process.argv.slice(2);
const root=resolve(import.meta.dirname,"../../..");
const isTable=id==="T";
assert(["A","B","T"].includes(id));
assert(["precheck","install","check","disable","enable","uninstall"].includes(phase)||(!isTable&&phase==="reinstall"));
const profile=resolve(import.meta.dirname,isTable?"../1345-table/profile-T":"../1345-finance/profile-"+id);
const sha=b=>createHash("sha256").update(b).digest("hex");
const pluginId=isTable?"com.zicode.devtools.table-merge-file":"com.zicode.finance.ledger";
const permission=isTable?"resource.read":"storage.plugin";
const pkg=join(root,isTable?"tests/fixtures/devtools-windows-file-tools/table-merge-file-0.1.0-candidate-01":"packages/finance-ledger-view");
const manifest=JSON.parse(read(join(pkg,"plugin.json")));
assert.equal(manifest.id,pluginId);assert.equal(manifest.version,"0.1.0");
assert.deepEqual(manifest.permissions.required.map(x=>x.name),[permission]);
assert.equal((manifest.permissions.optional??[]).length,0);
const hash=createHash("sha256");
const add=b=>{const len=Buffer.alloc(8);len.writeBigUInt64LE(BigInt(b.length));hash.update(len);hash.update(b)};
const scan=[""], files=[];
while(scan.length){
  const dir=scan.pop();
  assert(lstatSync(join(pkg,dir)).isDirectory());
  for(const item of readdirSync(join(pkg,dir)).sort()){
    const path=dir+item, file=join(pkg,path), stat=lstatSync(file);
    add(Buffer.from(path));
    if(stat.isDirectory()){hash.update("directory");scan.push(path+"/");continue}
    assert(stat.isFile() && stat.size<2**20);
    const b=read(file);hash.update("file");add(b);files.push({path,size:b.length,sha256:sha(b)});
  }
}
const contentSha256=hash.digest("hex");
if(isTable){
 const receipt=JSON.parse(read(pkg+"-verification.json"));
 assert.equal(receipt.directoryIndexSha256,"b07279a2d8c10034f33bedd25033dca737450cbf7e4190acdf9da1ce6a525917");
 assert.equal(sha(JSON.stringify(receipt.files)),receipt.directoryIndexSha256);
 const order=(a,b)=>a.path<b.path?-1:1;
 assert.deepEqual(files.sort(order),receipt.files.toSorted(order));
}else assert.equal(contentSha256,"0e6c54cb65ac50ec3a1e3642e361db5b67a51402cdac86d1ca84a5480772e332");
if(phase==="precheck"){console.log({pluginId,contentSha256,files:files.length});process.exit(0)}
assert(lstatSync(profile).isDirectory());
assert.deepEqual(JSON.parse(read(join(profile,"profile.json"))),{schemaVersion:1,kind:"zicode-isolated-desktop"});
assert.equal(read(join(profile,"data/webview/EBWebView/DevToolsActivePort"),"utf8").split(/\r?\n/)[0],new URL(debug).port);
if(!isTable){
 const file=join(profile,"system/scenes/eab762a03fd979a04cc4706e6536d382/agent/finance/paper-accounts.json");
 assert.equal(sha(read(file)),id==="A"?"d48fb741db2de7ec3f4673dae54f1e0e3dfbb0e701fce30781601347d259d7ed":"8be237874e76f74ba1c9fa76c0885cd118db02b6366a664b1d9e702ad9321641");
}
async function probe({pluginId,permission,pkg,contentSha256,isTable,phase}){
 try{
  const assert=(val,msg)=>{if(!val)throw Error(msg)};
  const target=window.__picotNative?.target;
  if(!target?.workspaceId||!window.__zicodeHostFetch||!window.__TAURI__?.core?.invoke)return {retry:true};
  const {invoke}=window.__TAURI__.core;
  assert(await invoke("desktop_entry_mode")==="regular","Unexpected entry");
  const sceneId=isTable?target.sceneId:"finance";
  const {PluginHostGateway}=await import(new URL("/native/plugins/plugin-host-gateway.js",location.origin).href);
  const {PluginCapabilityGateway}=await import(new URL("/native/plugins/plugin-capability-gateway.js",location.origin).href);
  const api=new PluginHostGateway({fetchImpl:window.__zicodeHostFetch});
  const tools=new PluginCapabilityGateway({fetchImpl:window.__zicodeHostFetch});
  const find=async()=> (await api.list(sceneId)).plugins.find(p=>p.id===pluginId);
  const log={pluginId,sceneId,phase,steps:[]};
  async function enabled(value){
    const p=await find();
    assert(p?.origin==="developer","Developer package missing");
    assert(p.enabled===value,value?"Expected enabled package":"Expected disabled package");
    if(value)assert(p.permissionGrants[permission]===true && Object.entries(p.permissionGrants).every(([name,allowed])=>!allowed||name===permission),"Grant scope");
    if(isTable){
      const catalog=await tools.searchTools(sceneId,{pluginId});
      const ids=["append","columns","inner","left"].map(x=>"devtools.table-merge-file."+x);
      assert(catalog.total===4 && JSON.stringify(catalog.items.map(x=>x.capabilityId).sort())===JSON.stringify(ids),"Four tools missing");
      assert(catalog.items.every(x=>x.pluginId===pluginId && x.enabled===value),"Tool availability mismatch");
      if(value){
        for(const capabilityId of ids){
          const {capability}=await tools.loadTool(sceneId,{pluginId,capabilityId,revision:catalog.revision});
          assert(capability.id===capabilityId&&capability.resourceInputMin===2&&capability.resourceInputMax===2&&
            JSON.stringify(capability.resourceInputLabels)===JSON.stringify(["Left table file","Right table file"]),"Input roles or capability identity");
        }
        log.loaded=ids;
      }
    }
    log.steps.push(value?"checked-enabled":"checked-disabled");
    return p;
  }
  if(phase==="install"||phase==="reinstall"){
    assert(!(await find()),"Expected a fresh fixture");
    const receipt=await invoke("install_previewed_developer_plugin",{sourcePath:pkg,contentSha256});
    assert(receipt.pluginId===pluginId,"Installation identity");
    if(phase==="reinstall"){
      // Byte-identical packages retain their scoped plugin permissions. Session
      // access still requires a new confirmation in the following view phase.
      const restored=await enabled(true);
      assert(restored.activationReview.packageRevision===receipt.packageRevision,"Reinstall revision");
      log.steps.push("identical-package-grant-restored");
      await api.setPermission(sceneId,pluginId,permission,false);
    }
    const initial=await enabled(false);
    assert(initial.activationReview.packageRevision===receipt.packageRevision && initial.permissionGrants[permission]!==true,"Unexpected initial grant");
  }
  if(phase==="install"||phase==="reinstall"||phase==="enable"){
    const p=await enabled(false);
    await api.activateReviewed(sceneId,pluginId,p.activationReview,[permission]);
    await enabled(true);
  }
  if(phase==="disable" || (phase==="install"&&isTable)){
    await enabled(true);
    await api.setEnabled(sceneId,pluginId,false);
    const p=await enabled(false);
    if(phase==="install"){await api.activateReviewed(sceneId,pluginId,p.activationReview,[permission]);await enabled(true)}
  }
  if(phase==="check")await enabled(true);
  if(phase==="uninstall"){
    await enabled(true);
    await api.uninstall(pluginId);
    assert(!(await find()),"Unexpected retained installation");
    log.steps.push("checked-removed");
  }
  return {...log,verified:true};
 }catch(e){return {error:"QA "+phase+" failed: "+String(e.message||e).slice(0,160)}}
}
for(let attempt=0;attempt<45;attempt++){
 const result=await inspectInstalledShell(debug,host,probe,{pluginId,permission,pkg,contentSha256,isTable,phase});
 if(result.retry){await sleep(400);continue}
 assert(result.verified);
 if(isTable && phase==="check"){
   const { verifyTableHost } = await import("../1345-table/host.mjs");
   result.host = await verifyTableHost(debug,host,profile);
 }
 console.log(JSON.stringify({...result,contentSha256}));process.exit(0);
}
throw Error("No isolated application workspace");
