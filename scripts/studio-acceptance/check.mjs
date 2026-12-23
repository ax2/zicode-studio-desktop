import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { localOrigin, selectInstalledShell, inspectStartingInstalledShell } from "../verify-windows-installed-shell.mjs";
const [scenario,phase,debugUrl,hostUrl,root,report]=process.argv.slice(2);
const host=localOrigin(hostUrl), debug=localOrigin(debugUrl);
const routes={
  diagnostic:["core.tools",".tool-directory-filters"], save:["core.tools",".tool-directory-filters"], quick:["core.tools",".tool-directory-filters"], upgrade:["core.tools",".tool-directory-filters"],
  tools:["core.tools",".tool-directory-filters"], result:["core.tools",".tool-directory-filters"], favorites:["core.tools",".tool-directory-filters"],
  blog:["com.zicode.blog",".blog-workspace"], mail:["com.zicode.mail",".mail-local"],
  visual:["com.zicode.visual-assets",".visual-assets-shell"], browser:["com.zicode.browser","input.browser-address"],
  notes:["com.zicode.notes",".notes-nav, .notes-state-panel"]
};
if(process.env.STUDIO_RUNNER_ENVIRONMENT!=="github-hosted"||!Object.hasOwn(routes,scenario)) throw Error("Unexpected environment");
const [plugin,selector]=routes[scenario];
const module=await import("./accept-"+scenario+".mjs");
const test=module["test"+scenario[0].toUpperCase()+scenario.slice(1)];
await inspectStartingInstalledShell(debugUrl,hostUrl,()=>true,()=>({ready:!!document.body}));
const targets=await (await fetch(new URL("json/list",debug),{redirect:"error"})).json();
const url=selectInstalledShell(targets,host,debug);
if(!url) throw Error("No isolated Studio view");
const socket=new WebSocket(url);
const pending=new Map();
const probes=new Set();
let seq=0;
socket.onmessage=({data})=>{
  const {id,error,result,method,params}=JSON.parse(data);
  if(scenario==="upgrade" && method==="Network.responseReceived") {
    const response=params.response;
    const u=new URL(response.url);
    if(u.origin===host.origin && u.pathname==="/v2/plugin-capabilities/invoke"){
      console.log("Synthetic invocation",response.status);
      if(response.status>=400)probes.add(params.requestId);
    }
  }
  if(scenario==="upgrade" && method==="Network.loadingFinished" && probes.delete(params.requestId)){
    command("Network.getResponseBody",{requestId:params.requestId}).then(({body,base64Encoded})=>{
      if(base64Encoded)return;
      const code=JSON.parse(body)?.error?.code;
      if(typeof code==="string" && /^[a-zA-Z_0-9.-]{1,70}$/.test(code))console.log("Synthetic tool error code:",code);
    }).catch(()=>{console.log("Could not read error code")});
  }
  if(!pending.has(id))return;
  const op=pending.get(id);
  pending.delete(id);
  clearTimeout(op.timeout);
  if(error) op.reject(Error(error.message));
  else op.resolve(result);
};
const command=(method,params={})=>new Promise((resolve,reject)=>{
  const id=++seq;
  const timeout=setTimeout(()=>{pending.delete(id);reject(Error("Timeout "+method));},210000);
  pending.set(id,{resolve,reject,timeout});
  socket.send(JSON.stringify({id,method,params}));
});
async function evaluate(fn,...args){
  const call="("+fn.toString()+")(..."+JSON.stringify(args)+")";
  const expression="location.origin === "+JSON.stringify(host.origin)+" ? "+call+" : Promise.reject(Error('Not the isolated Host'))";
  const {result,exceptionDetails}=await command("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
  if(exceptionDetails) throw Error(exceptionDetails.exception?.description?.slice(0,900)??exceptionDetails.text);
  return result.value;
}
async function capture(label){
  const {data}=await command("Page.captureScreenshot",{format:"png",fromSurface:true});
  await writeFile(join(report,phase+"-"+label+".png"),Buffer.from(data,"base64"));
}
async function visit(plugin,selector){
  const ready=async (fn,name)=>{
    for(let n=0;n<300;n++){
      const value=fn();
      if(value)return value;
      await new Promise(resolve=>setTimeout(resolve,80));
    }
    throw Error("Missing installed "+name);
  };
  const entry=await ready(()=>document.querySelector('button[data-plugin-id="'+plugin+'"]:not([disabled])'),plugin);
  if(document.body.dataset.activePlugin!==plugin)entry.click();
  await ready(()=>document.body.dataset.activePlugin===plugin && [...document.querySelectorAll(selector)].some(e=>e.getClientRects().length&&!e.closest("[hidden],.hidden,.plugin-surface-hidden")),selector);
  return plugin;
}
try {
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=()=>reject(Error("Isolated socket unavailable"));});
  await command("Page.enable");
  if(scenario==="upgrade")await command("Network.enable");
  if(phase!=="setup")await evaluate(visit,plugin,selector);
  const result=typeof module[scenario]==="function"?await module[scenario]({command,evaluate,capture,phase,root}):await evaluate(test,phase,root);
  if(!result||result.error||result.ok===false)throw Error("Check failed "+JSON.stringify(result).slice(0,900));
  await delay(250);
  await capture("pass");
  await writeFile(join(report,phase+".json"),JSON.stringify(result,null,2));
  console.log("PASS",scenario,phase,JSON.stringify(result).slice(0,1100));
}catch(error){
  console.error(error.message);
  process.exitCode=1;
  try{
    console.log("UI",await evaluate(()=>({plugin:document.body.dataset.activePlugin,stage:document.documentElement.dataset.studioVisualStep||document.documentElement.dataset.studioBrowserStep,summary:document.body.innerText.slice(0,1800)})));
    await capture("failure");
  }catch{console.error("Isolated view unavailable");}
}finally{
  socket.close();
}
