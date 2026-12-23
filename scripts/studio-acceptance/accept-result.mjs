import {installLocal} from "./diagnostic-install.mjs";
export async function result(context){
  await installLocal(context,"com.zicode.studio-diagnostic");
  return context.evaluate(testResult,context.phase);
}
export async function testResult(phase){
  const one=s=>document.querySelector(s);
  const all=s=>[...document.querySelectorAll(s)];
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  async function wait(read,label){
    for(let n=0;n<100;n++){
      const v=read();
      if(v)return v;
      await pause(80);
    }
    throw Error("Missing "+label);
  }
  function check(value,label){if(!value)throw Error(label);}
  async function set(el,value){
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));
    await pause(180);
  }
  const open=await wait(()=>all(".manual-tool-directory-list article").find(c=>c.querySelector("h2").textContent==="Studio Echo 1382")?.querySelector("button[data-directory-tool]:enabled"),"installed echo");
  open.click();
  const editor=await wait(()=>one(".tool-detail form textarea.tool-input-long-text"),"echo input");
  const marker="对照.[一]";
  const text=Array.from({length:42},(_,n)=>"测试行 "+(n+1)+([1,15,38].includes(n)?" "+marker:"")).join("\n");
  const result=()=>one("textarea[data-tool-result]");
  const find=()=>one(".tool-result-find input");
  const count=()=>one(".tool-result-find [role=status]")?.textContent;
  const next=()=>all(".tool-result-find button")[1].click();
  const prev=()=>all(".tool-result-find button")[0].click();
  const run=async content=>{
    const last=result();
    await set(editor,content);
    (await wait(()=>one('.tool-detail form button[type=submit]:enabled'),"run tool")).click();
    await wait(()=>result()&&result()!==last&&result().value.includes("测试行"),"new echo receipt");
    return result().value;
  };
  const receipt=await run(text);
  check(JSON.parse(receipt).text===text,"text changed");
  const view=await wait(()=>all(".tool-detail select").find(x=>[...x.options].some(o=>o.textContent.endsWith("text"))),"text selector");
  const key=[...view.options].find(o=>o.textContent.endsWith("text")).value;
  await set(view,key);
  check(result().value===text,"field contents");
  one(".tool-result-actions button[aria-expanded]").click();
  await wait(find,"find action");
  await set(find(),marker);
  await wait(()=>count()==="0 / 3","three matches");
  const positions=[];
  for (const [expected,move] of [[1,next],[2,next],[3,next],[1,next],[3,prev]]){
    move();
    await wait(()=>count()===expected+" / 3","step "+expected);
    const t=result();
    check(t.value.slice(t.selectionStart,t.selectionEnd)===marker,"wrong selection");
    check(t.selectionStart===[...text.matchAll(/对照\.\[一\]/g)][expected-1].index,"wrong position");
    positions.push([expected,t.selectionStart,t.scrollTop]);
  }
  check(positions[2][2]>positions[0][2],"did not scroll");
  await set(find(),"no-such-match-1672");
  check(count()&&!count().includes("/")&&all(".tool-result-find button").every(n=>n.disabled),"empty state");
  await set(find(),marker);
  prev();await wait(()=>count()==="3 / 3","reselect before switch");
  await set(view,"");
  const status=()=>({start:result().selectionStart,end:result().selectionEnd,scroll:result().scrollTop,query:find()?.value??null,length:result().value.length});
  const afterSwitch=status();
  check(result().value===receipt&&find()?.value===""&&afterSwitch.start===afterSwitch.end,"field change "+JSON.stringify(afterSwitch));
  await set(find(),marker);
  next();await wait(()=>count()==="1 / 3","reset on new field");
  one(".tool-result-actions button:last-of-type").click();
  check(result().selectionStart===0&&result().selectionEnd===receipt.length,"select all altered");
  const again=await run(text+"\nrepeated");
  check(JSON.parse(again).text===text+"\nrepeated"&&!find()&&result().selectionStart===result().selectionEnd,"stale match after rerun "+JSON.stringify(status()));
  check(!Object.values(localStorage).some(s=>s.includes("no-such-match-1672")),"query persisted");
  const another=all(".tool-detail select").find(el=>[...el.options].some(o=>o.textContent.endsWith("text")));
  await set(another,key);
  one(".tool-result-actions button[aria-expanded]").click();
  await wait(find,"find again");
  await set(find(),marker);
  prev();await wait(()=>count()==="3 / 3","last hit");
  return {phase,positions,afterSwitch,checked:["three literal matches","forward and backward wrap","no match","field change reset","select entire original","rerun cleared","last match"]};
}
