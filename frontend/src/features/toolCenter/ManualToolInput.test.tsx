import { act, fireEvent } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { ManualToolDetail } from "./ManualToolDetail";
import { ManualToolInput } from "./ManualToolInput";
import type { ManualTool, ManualToolApi } from "./manual-tools";
import { toolFields } from "./manual-tool-fields";

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async()=>{for(const root of roots.splice(0)) await act(async()=>root.unmount());document.body.replaceChildren();});
async function mount(schema:unknown) {
  setLocale("en"); const container=document.createElement("div");document.body.append(container); const root=createRoot(container);roots.push(root);
  const tool:ManualTool={toolId:"typed",accessId:"typed",pluginId:"fixture",capabilityId:"typed",title:"Typed",applicationName:"Fixture",publisher:"Studio",version:"0.1.0",runtime:"javascript",enabled:true};
  const api:ManualToolApi={searchTools:vi.fn(),loadTool:vi.fn(async()=>({pluginId:"fixture",version:"0.1.0",revision:"rev",enabled:true,capability:{id:"typed",inputSchema:schema},permissions:[]})),invoke:vi.fn(async()=>({result:{received:true}}))};
  await act(async()=>root.render(<ManualToolDetail tool={tool} revision="rev" api={api} scope={{sceneId:"programming",workspaceId:"workspace"}} />));
  const field=(key:string)=>container.querySelector(`[id$="-${key}"]`) as HTMLInputElement;
  const change=async(key:string,value:string)=>{await act(async()=>fireEvent.change(field(key),{target:{value}}));};
  const submit=async()=>{await act(async()=>fireEvent.submit(container.querySelector("form") as HTMLFormElement));};
  return{container,api,field,change,submit};
}
it("renders scalar controls and sends false, zero and selected numeric values with JSON types",async()=>{
  const {api,field,change,submit}=await mount({type:"object",required:["count","flag"],properties:{count:{type:"integer",minimum:0,maximum:10},flag:{type:"boolean"},ratio:{type:"number",enum:[0.5,1]},note:{type:"string",enum:["", "literal"]},optional:{type:"number"}}});
  expect(field("count").tagName).toBe("INPUT");expect(field("flag").tagName).toBe("SELECT");
  await change("count","0");await change("flag","1");await change("ratio","0");await change("note","0");await submit();
  expect(api.invoke).toHaveBeenCalledWith("programming","workspace","fixture","typed",{count:0,flag:false,ratio:0.5,note:""},{catalogRevision:"rev"});
});
it("does not invoke on required, range, integer or precision failures and focuses the invalid field",async()=>{
  const {api,container,field,change,submit}=await mount({type:"object",required:["count"],properties:{count:{type:"integer",minimum:0,maximum:10}}});
  await submit();expect(api.invoke).not.toHaveBeenCalled();expect(document.activeElement).toBe(field("count"));
  for(const invalid of ["11","1.5","9007199254740993"]) {await change("count",invalid);await submit();expect(api.invoke).not.toHaveBeenCalled();expect(container.querySelector('[role="alert"]')).toBeTruthy();}
  await change("count","2");await submit();expect(api.invoke).toHaveBeenCalledTimes(1);expect(container.querySelector('[role="alert"]')).toBeNull();
});
it("keeps required empty string legal and counts Unicode code points",async()=>{
  const {api,change,submit}=await mount({type:"object",required:["text"],properties:{text:{type:"string",maxLength:1}}});
  await submit();expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",{text:""},{catalogRevision:"rev"});
  await change("text","😀");await submit();expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",{text:"😀"},{catalogRevision:"rev"});
});
it("keeps bounded short strings compact without changing their multiline value",async()=>{
  const {api,field,change,submit}=await mount({type:"object",required:["short"],properties:{
    short:{type:"string",maxLength:4},long:{type:"string"},
  }});
  expect(field("short").tagName).toBe("TEXTAREA");
  expect(field("short").getAttribute("rows")).toBe("1");
  expect(field("short").classList.contains("tool-input-short-text")).toBe(true);
  expect(field("long").getAttribute("rows")).toBe("6");
  await change("short","a\nb");await submit();
  expect(api.invoke).toHaveBeenCalledWith("programming","workspace","fixture","typed",{short:"a\nb"},{catalogRevision:"rev"});
});
it("offers declared scalar defaults only after an explicit click",async()=>{
  const {api,container,field,submit}=await mount({type:"object",properties:{
    width:{type:"string",default:"1600",minLength:1,maxLength:4},
    format:{type:"string",enum:["png","webp"],default:"webp"},
    enabled:{type:"boolean",default:false},
  }});
  await submit();
  expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",{}, {catalogRevision:"rev"});
  const useDefault=async(preview:string)=>{
    const button=Array.from(container.querySelectorAll("button")).find(node=>node.textContent?.includes(`Use declared default: ${preview}`));
    expect(button).toBeTruthy();
    await act(async()=>fireEvent.click(button as HTMLButtonElement));
  };
  await useDefault("1600"); await useDefault("webp"); await useDefault("false");
  expect(field("width").value).toBe("1600");
  expect(field("format").value).toBe("1");
  expect(field("enabled").value).toBe("1");
  await submit();
  expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",
    {width:"1600",format:"webp",enabled:false},{catalogRevision:"rev"});
});
it("renders structured JSON fields and invokes with arrays and objects",async()=>{
  const {api,field,change,submit,container}=await mount({type:"object",required:["files","options"],properties:{
    files:{type:"array",items:{type:"string"},minItems:1},
    options:{type:"object",properties:{dryRun:{type:"boolean"}}},
  }});
  expect(field("files").tagName).toBe("TEXTAREA");
  expect(field("files").getAttribute("aria-describedby")).toContain("hint");
  await submit();expect(api.invoke).not.toHaveBeenCalled();expect(document.activeElement).toBe(field("files"));
  await change("files",'["one.txt","two.txt"]');await change("options",'{"dryRun":true}');await submit();
  expect(api.invoke).toHaveBeenCalledWith("programming","workspace","fixture","typed",
    {files:["one.txt","two.txt"],options:{dryRun:true}},{catalogRevision:"rev"});
  await change("files",'[9007199254740993]');await submit();
  expect(api.invoke).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("number");
});

it("keeps required fields first in provider order and renders plain accessible descriptions", async()=>{
  const schema={type:"object",required:["text","count"],properties:{
    secondary:{type:"string",title:"Supplement",description:"<img src=x onerror=alert(1)>\nCompare only if supplied"},
    text:{type:"string",description:"Source report"},count:{type:"integer",description:"Number of reports"},
    flag:{type:"boolean",description:"Include details"},
  }};
  expect(toolFields(schema)?.map(field=>field.key)).toEqual(["text","count","secondary","flag"]);
  const {container,api,field,change,submit}=await mount(schema);
  const controls=Array.from(container.querySelectorAll("form textarea, form input, form select"));
  expect(controls).toEqual([field("text"),field("count"),field("secondary"),field("flag")]);
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  for(const key of ["text","count","secondary","flag"]) {
    const hints=field(key).getAttribute("aria-describedby")?.split(" ").map(id=>document.getElementById(id)?.textContent).join(" ");
    expect(hints).toContain(key==="text"?"Source report":key==="count"?"Number of reports":key==="secondary"?"Compare only if supplied":"Include details");
    expect(hints).toContain(["text","count"].includes(key)?"Required input":"Optional input");
  }
  await change("text","source"); await change("count","0"); await submit();
  expect(api.invoke).toHaveBeenCalledWith("programming","workspace","fixture","typed",{text:"source",count:0},{catalogRevision:"rev"});
});

it("provides result navigation only after execution and never moves focus automatically",async()=>{
  const scroll=vi.fn(); const previous=HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView=scroll;
  try {
    const {container,api,field,submit}=await mount({type:"object",properties:{text:{type:"string"}}});
    const button=(text:string)=>Array.from(container.querySelectorAll("button")).find(node=>node.textContent===text);
    const click=async(text:string)=>{const target=button(text);if(!target) throw new Error(`Missing button: ${text}`);await act(async()=>fireEvent.click(target));};
    expect(button("View latest execution")).toBeUndefined();
    const empty = container.querySelector(".tool-detail-empty");
    expect(empty?.textContent).toBe("Run the tool to see the result.");
    expect(empty?.closest(".tool-detail-pane")?.previousElementSibling?.tagName).toBe("FORM");
    field("text").focus(); await submit();
    expect(document.activeElement).toBe(field("text")); expect(scroll).not.toHaveBeenCalled();
    await click("View latest execution");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Latest execution");
    expect(scroll).toHaveBeenLastCalledWith({block:"start"});
    await click("Back to inputs");
    expect(document.activeElement).toBe(container.querySelector("form"));
    expect(api.invoke).toHaveBeenCalledTimes(1);
    vi.mocked(api.invoke).mockResolvedValue({result:{contractVersion:"1.0.0-rc.1",ok:false,data:null,error:{code:"INVALID",message:"Try again"}}});
    await submit(); await click("View latest execution");
    expect(document.activeElement?.querySelector('[role="alert"]')?.textContent).toContain("INVALID");
    expect(container.querySelector(".tool-detail-empty")).toBeNull();
    expect(api.invoke).toHaveBeenCalledTimes(2);
  } finally { HTMLElement.prototype.scrollIntoView=previous; }
});

it("restores an edited optional input to omission without losing required values", async()=>{
  const {api,container,change,submit,field}=await mount({type:"object",required:["text"],properties:{
    text:{type:"string"},options:{type:"string",minLength:1},count:{type:"integer"},flag:{type:"boolean"},
  }});
  await change("text","keep"); await change("options","{}"); await change("count","0"); await change("flag","1");
  await submit();
  expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",{text:"keep",options:"{}",count:0,flag:false},{catalogRevision:"rev"});
  await change("options",""); await submit();
  expect(container.querySelector('[role="alert"]')).toBeTruthy();
  const omit=()=>Array.from(container.querySelectorAll("button")).filter(e=>e.textContent==="Omit optional input");
  expect(omit()).toHaveLength(3);
  for(const button of omit()) await act(async()=>fireEvent.click(button));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(field("text").value).toBe("keep");
  await submit();
  expect(api.invoke).toHaveBeenLastCalledWith("programming","workspace","fixture","typed",{text:"keep"},{catalogRevision:"rev"});
  expect(omit()).toHaveLength(0);
});

it("shows accessible Unicode character limits without silently truncating pasted text",async()=>{
  const {container,field,change,submit,api}=await mount({type:"object",required:["text"],properties:{text:{type:"string",minLength:1,maxLength:2}}});
  await change("text","😀中");
  expect(container.textContent).toContain("2 characters · allowed 1–2");
  expect(field("text").getAttribute("aria-invalid")).toBe("false");
  expect(field("text").getAttribute("aria-describedby")).toContain("-length");
  await change("text","😀中a");
  expect(field("text").value).toBe("😀中a");
  expect(field("text").getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("Outside allowed text length");
  await submit();expect(api.invoke).not.toHaveBeenCalled();
  await change("text","ok");await submit();expect(api.invoke).toHaveBeenCalledTimes(1);
});

it("keeps live character counts after the shell translates retained tool content",async()=>{
  // @ts-expect-error the shell translator is JavaScript shared with the native app.
  const {translateDocument}=await import("../../../../public/i18n.js");
  const {container,field,change}=await mount({type:"object",required:["text"],properties:{text:{type:"string",maxLength:8192}}});
  translateDocument(container);
  await change("text","😀中abc");
  translateDocument(container);
  expect(field("text").value).toBe("😀中abc");
  expect(container.textContent).toContain("5 characters · allowed 0–8192");
});

it.each([
  ["string", "line 1\r\nline 2", "line 1\nline 3"],
  ["object", '{\r\n  "value": 1\r\n}', '{\n  "value": 2\n}'],
] as const)("preserves an unchanged %s textarea across newline normalization", async (kind, original, editing) => {
  const rootElement = document.createElement("div");
  document.body.append(rootElement);
  const root = createRoot(rootElement);
  roots.push(root);
  const onChange = vi.fn();
  await act(async () => root.render(<ManualToolInput id="test-newlines" value={original}
    field={{ key: "text", label: "Source", required: true, kind }} disabled={false} invalid={false} onChange={onChange} />));
  const editor = rootElement.querySelector("textarea");
  if (!editor) throw Error("textarea not mounted");
  expect(editor.value).toBe(original.replaceAll("\r\n", "\n"));
  fireEvent.change(editor);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: editing } });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(editing);
});
