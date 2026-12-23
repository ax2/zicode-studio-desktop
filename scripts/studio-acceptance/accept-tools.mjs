export async function testTools(phase){
  const one=s=>document.querySelector(s);
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  async function wait(fn,label) {
    for(let i=0;i<120;i++){
      const el=fn();
      if(el)return el;
      await sleep(75);
    }
    throw Error("Timed out: "+label);
  }
  const set=(el,value)=>{
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==="INPUT"?"input":"change",{bubbles:true}));
  };
  const source=()=>one(".tool-directory-filters select");
  const availability=()=>document.querySelectorAll(".tool-directory-filters select")[1];
  const search=()=>one(".tool-directory-filters input[type=search]");
  const saved=()=>one(".tool-preset-body select");
  const name="Studio 组合 1673";
  await wait(()=>source()?.querySelector('option[value="@builtin"]')&&!source()?.disabled,"loaded sources");
  const cardNames=[...document.querySelectorAll(".tool-center-grid[aria-busy] article h2")].map(n=>n.innerText);
  const catalog={cards:cardNames.slice(0,6),count:cardNames.length,sources:[...source().options].map(n=>n.value).slice(0,10)};
  console.log(catalog);
  const ready=()=>wait(()=>source()&&!source().disabled&&availability()&&!availability().disabled,"directory");
  await ready();
  one(".tool-filter-presets summary").click();
  const input=await wait(()=>one(".tool-preset-body input"),"preset editor");
  if(phase==="first"){
    set(source(),"@builtin");
    await sleep(300);await ready();
    set(availability(),"available");
    await sleep(300);await ready();
    set(search(),"test-query-1673");
    await sleep(400);await ready();
    set(input,name);
    const save=await wait(()=>one(".tool-preset-body input + button:enabled"),"save");
    save.click();
    await wait(()=>saved()?.value===name,"durable preset");
    if(search().value!=="test-query-1673") throw Error("Search changed on save");
    return {catalog, saved:saved().value, source:source().value,availability:availability().value};
  }
  if(phase==="other"||phase==="verified"){
    if(saved())throw Error("Unexpected preset in clean profile or after deletion");
    return {catalog,empty:true};
  }
  if(phase!=="restart"||!saved()||![...saved().options].some(x=>x.value===name)) throw Error("Saved preset did not survive restart");
  if(search().value==="test-query-1673")throw Error("Search leaked into restart");
  set(search(),"other-query-1673");
  await sleep(350);await ready();
  set(saved(),name);
  (await wait(()=>one(".tool-preset-body button.ui-button--primary:enabled"),"apply")).click();
  await wait(()=>source().value==="@builtin"&&availability().value==="available","apply saved filters");
  await ready();
  if(search().value!=="other-query-1673")throw Error("Preset replaced live query");
  one(".tool-preset-body button.ui-button--ghost").click();
  await wait(()=>one(".tool-preset-body button.ui-button--danger"),"delete prompt");
  (await wait(()=>one(".tool-preset-body button.ui-button--secondary"),"cancel")).click();
  await wait(()=>saved()?.value===name&&one(".tool-preset-body button.ui-button--ghost"),"retained preset");
  one(".tool-preset-body button.ui-button--ghost").click();
  (await wait(()=>one(".tool-preset-body button.ui-button--danger"),"confirm")).click();
  await wait(()=>!saved()&&one(".tool-preset-body input"),"deleted preset");
  return {catalog,applied:true,retainedQuery:true,cancelled:true,deleted:true};
}
