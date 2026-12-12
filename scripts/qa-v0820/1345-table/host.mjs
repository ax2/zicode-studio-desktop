import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inspectInstalledShell } from "../../verify-windows-installed-shell.mjs";

// Runs in the candidate's owned WebView. Return only the current test's
// temporary grants to the caller, never print or persist credentials.
async function execute(mode, files) {
  const {instanceId:runtimeId, sessionId, sceneId} = window.__picotNative.target;
  const check = (ok, reason) => { if(!ok) throw Error(reason); };
  const owner = {runtimeId,sessionId,pluginId:"com.zicode.devtools.table-merge-file",
    capabilityId:"devtools.table-merge-file."+mode};
  async function post(action, body) {
    const response = await window.__zicodeHostFetch("/v2/plugin-resources/"+action,
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const result = await response.json();
    check(response.ok,action+" "+response.status+" "+(result.error?.code??"unknown"));
    return result;
  }
  try {
    check(sceneId==="programming" && runtimeId && sessionId,"Unexpected scope");
    const refs=[];
    for(const file of files){
      const preview=()=>post("prepare-local-file",{schemaVersion:1,owner,relativePath:file.name});
      const denied=await preview();
      check(denied.contentRead===false,"Premature read");
      const cancel=await post("cancel-local-file",{schemaVersion:1,owner,grantId:denied.grantId,confirmed:false});
      check(cancel.contentRead===false,"Cancellation read the file");
      const review=await preview();
      check(review.contentRead===false,"Read without consent");
      const source=await post("commit-local-file",{schemaVersion:1,owner,grantId:review.grantId,confirmed:true});
      check(source.contentVersion===file.digest,"Unexpected source");
      refs.push({schemaVersion:1,owner,resourceId:source.resourceId,contentVersion:source.contentVersion});
    }
    const input={leftFormat:"csv",rightFormat:mode==="append"?"tsv":"json"};
    if(["left","inner"].includes(mode)) Object.assign(input,{leftKey:"id",rightKey:"id"});
    const req={access:refs[0],additionalAccesses:[refs[1]],input};
    const {callId,hostInstanceId}=await post("prepare-call",{schemaVersion:1,...req});
    const result=await post("invoke-call",{...req,callId,hostInstanceId});
    check(result.result?.ok && result.resources?.length===2,"Merge failed");
    const grants=[];
    for(const [i,out] of result.resources.entries()){
      check(out.mimeType===["text/csv","application/json"][i] &&
        refs.every((ref,k)=>out.derivedFromAll[k].resourceId===ref.resourceId),"Wrong output provenance");
      const source={schemaVersion:1,owner,resourceId:out.resourceId,contentVersion:out.contentVersion};
      const review=await post("prepare-save",{schemaVersion:1,source});
      grants.push({source,grantId:review.grantId,path:review.preview.relativePath});
    }
    return {grants,rows:result.result.data.outputRows};
  } catch(e) {return {error:"Table "+mode+": "+e.message.slice(0,110)};}
}

async function save(grants) {
  const request=async (action,body)=>{
    const response=await window.__zicodeHostFetch("/v2/plugin-resources/"+action,
      {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({schemaVersion:1,...body})});
    return {ok:response.ok,data:await response.json()};
  };
  const paths=[];
  for(const {source,grantId,path} of grants){
    const refused=await request("commit-save",{source,grantId,confirmed:false});
    if(refused.ok)return {error:"Saved without consent"};
    const conflict=await request("commit-save",{source,grantId,confirmed:true});
    if(conflict.ok || conflict.data.error?.code!=="resource_save_conflict")return {error:"Missing save conflict"};
    const fresh=await request("prepare-save",{source});
    if(!fresh.ok || fresh.data.preview.relativePath===path)return {error:"Missing fresh destination"};
    const saved=await request("commit-save",{source,grantId:fresh.data.grantId,confirmed:true});
    if(!saved.ok)return {error:"Save retry failed"};
    paths.push(fresh.data.preview.relativePath);
  }
  return {paths};
}

export async function verifyTableHost(debug,host,profile){
  assert.equal(process.env.STUDIO_RUNNER_ENVIRONMENT,"github-hosted");
  assert.equal(profile,resolve(import.meta.dirname,"profile-T"));
  const root=join(profile,"system"), fixture=name=>readFileSync(join(import.meta.dirname,"synthetic",name));
  const sha=b=>createHash("sha256").update(b).digest("hex");
  function local(name,create=false){
    const parts=name.split(/[\\/]/);
    assert(parts.every(p=>/^[a-zA-Z0-9._ -]+$/.test(p)&&!p.endsWith(".")&&!p.endsWith(" ")));
    if(create)assert(parts[0]===".zicode" && parts[1]==="outputs" && parts.length===4);
    let dir=root;
    for(const part of parts){
      if(create && dir!==root && !lstatSync(dir,{throwIfNoEntry:false}))mkdirSync(dir);
      assert(lstatSync(dir).isDirectory());
      dir=join(dir,part);
    }
    return dir;
  }
  const names=["left.csv","right.json","right.tsv","right-equal.json","old-draft.csv"];
  for(const name of names)writeFileSync(local(name),fixture(name),{flag:"wx"});
  const report={};
  for(const [mode,n] of Object.entries({left:193,inner:97,append:384,columns:192})){
    const namesIn=["left.csv",mode==="append"?"right.tsv":mode==="columns"?"right-equal.json":"right.json"];
    const inputs=namesIn.map(name=>({name,digest:sha(fixture(name))}));
    const {grants,rows}=await inspectInstalledShell(debug,host,execute,mode,inputs);
    assert.equal(rows,n);
    const formats=["csv","json"];
    for(const [i,g] of grants.entries()){
      assert.equal(g.source.contentVersion,sha(fixture(mode+".expected."+formats[i])));
      writeFileSync(local(g.path,true),fixture("occupied."+formats[i]),{flag:"wx"});
    }
    const {paths}=await inspectInstalledShell(debug,host,save,grants);
    assert.equal(paths.length,2);
    for(const [i,ext] of formats.entries()){
      const path=local(paths[i]);
      assert(lstatSync(path).isFile());
      assert(readFileSync(path).equals(fixture(mode+".expected."+ext)));
      assert(readFileSync(local(grants[i].path)).equals(fixture("occupied."+ext)));
    }
    report[mode]={rows,checkedExports:paths.length,conflicts:2,cancelledInputs:2};
  }
  for(const name of names)assert(readFileSync(local(name)).equals(fixture(name)));
  return {report,originalsIntact:true,syntheticDraftFileIntact:true};
}
