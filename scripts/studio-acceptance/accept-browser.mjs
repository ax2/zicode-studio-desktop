// Run only inside the verified installed Studio WebView in a disposable hosted runner.
export async function testBrowser(phase, root) {
  const passed=[];
  const stage=value=>document.documentElement.dataset.studioBrowserStep=value;
  const check=(condition, label)=>{if (!condition)throw Error(label);passed.push(label);};
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const wait=async(read,label,duration=12000)=>{
    const until=Date.now()+duration;
    while(Date.now()<until){const value=await read();if(value)return value;await pause(70);}
    throw Error("Timeout: "+label);
  };
  const one=(s,el=document)=>el.querySelector(s);
  const many=(s,el=document)=>[...el.querySelectorAll(s)];
  const input=(el,value)=>{
    el.value=value;
    el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));
  };
  const invoke=(name,args={})=>globalThis.__TAURI__.core.invoke(name,args);
  const state=()=>invoke("browser_get_state");
  const session=async()=>(await state()).session;
  const save=(snapshot,tabs=snapshot.tabs,activeTab=snapshot.activeTab)=>invoke("browser_save_session",{expectedRevision:snapshot.revision,tabs,activeTab});
  const books=(request={kind:"list"})=>invoke("browser_bookmarks",{request});
  const a="23456789-dbbb-42a6-be78-123456789abc";
  const b="23456789-dbbb-42a6-be78-123456789abd";
  const title="StudioSameTitle";
  const tabA={id:a,title,url:"about:blank"};
  const tabB={id:b,title,url:"http://127.0.0.1:41975/keep-closed"};
  const getClosed=s=>s.closedTabs.map(x=>x.tab.id).join();
  const available=el=>el&&!el.matches(":disabled")&&!el.hidden&&el.getClientRects().length&&el;
  const options=async name=>{
    const details=await wait(()=>one("details.browser-options"),"browser menu");
    if(!details.open)one("summary",details).click();
    await pause(170);
    const command=await wait(()=>available(one('button[data-i18n-text="'+name+'"]',details)),name);
    command.click();
    await pause(200);
  };
  const closed=async fail=>{
    stage(fail?"conflict-closed-tabs":"restore-closed-tabs");
    const snapshot=await session();
    check(getClosed(snapshot)===[a,b].join(),"two same title records remain");
    await options("Search closed tabs");
    const dialog=await wait(()=>one(".browser-tab-search-dialog[open]"),"closed search dialog");
    const query=one("input",dialog);
    const rows=()=>many("button.browser-tab-search-result",dialog);
    input(query,"studiosametitle");
    check(rows().length===2&&rows()[0].title===tabB.url&&rows()[1].title===tabA.url,"title matches in reverse order by close");
    input(query,"keep-closed");
    check(rows().length===1&&rows()[0].title===tabB.url,"URL query selects second item");
    input(query,"StudioSameTitle about:blank");
    check(rows().length===1&&rows()[0].title===tabA.url,"non-latest record selected");
    if (fail) await save(await session());
    rows()[0].click();
    if(fail){
      await wait(()=>/Browser session changed; reload before saving|会话已被其他窗口修改|会话已变|会话发生变化/.test(one(".browser-tab-search-status",dialog)?.textContent),"stale session rejected");
      check(dialog.open&&rows().length===1&&getClosed(await session())===[a,b].join(),"restore failure retained selected and unselected records");
    } else {
      await wait(()=>!dialog.open,"successful close of picker");
      const result=await session();
      check(result.activeTab===a&&result.tabs.some(tab=>tab.id===a)&&!result.tabs.some(tab=>tab.id===b)&&getClosed(result)===b,"restored exactly one earlier matching tab");
      await options("Search closed tabs");
      await wait(()=>one(".browser-tab-search-dialog[open]"),"reopen closed search");
      const rows=many(".browser-tab-search-result");
      check(rows.length===1&&rows[0].title===tabB.url,"only untouched closed record remains");
    }
  };
  try {
    if (!["setup","first","restart"].includes(phase)||!/[\\/]studio-check-browser[\\/]fixture$/i.test(root))throw Error("Expected isolated runner browser fixture");
    stage("profile");
    const current=await state();
    check(!current.private,"regular Studio desktop profile");
    if(phase==="setup"){
      const s=current.session;
      if(s.closedTabs.length||s.tabs.length>1||s.tabs.some(t=>t.url!=="about:blank")||(await books()).bookmarks.length)throw Error("Expected a new empty isolated profile");
      const live=s.tabs.length?s.tabs:[{id:crypto.randomUUID(),url:"about:blank",title:"StudioEmpty"}];
      const seeded=await save(s,[...live,tabA,tabB],live[0].id);
      const next=await save(seeded,live,live[0].id);
      check(getClosed(next)===[a,b].join(),"staged two local-only closed items");
      return {phase,passed};
    }
    await wait(()=>one(".browser-options summary")?.getClientRects().length,"browser mount");
    await pause(500);
    if(phase==="restart"){
      check((await books()).bookmarks.length===6,"all original bookmark records persisted");
      await closed(false);
      return {phase,passed};
    }
    stage("open-bookmarks");
    await options("Bookmarks");
    const dialog=await wait(()=>one(".browser-bookmarks-dialog[open]"),"bookmarks manager");
    const panel=()=>one(".browser-bookmark-import",dialog);
    const field=()=>one(".browser-bookmarks-content",dialog);
    const button=(scope,pattern)=>many("button",scope).find(x=>pattern.test(x.textContent.trim()));
    const idle=()=>wait(()=>field()&&!field().disabled,"file dialog finished",48000);
    const press=async(pattern,scope=dialog)=>{
      const el=await wait(()=>available(button(scope,pattern)),"button "+pattern);
      el.click();
      await pause(100);
    };
    stage("import-html");
    await press(/^(Import HTML|导入 HTML)/);
    await idle();
    const skip=await wait(()=>one('input[type="checkbox"]',panel()),"import review");
    const summary=()=>many("p",panel()).map(x=>x.textContent).join(" ");
    check(/(6 bookmarks|6 个书签)/.test(summary())&&!skip.checked,"six originals preserved by default");
    skip.click();
    check(/(5 bookmarks|5 个书签)/.test(summary()),"default port and host case counted once");
    skip.click();
    input(one("input.ui-input",panel()),"StudioFixture");
    await press(/^(Import bookmarks|导入书签)$/,panel());
    await idle();
    const original=await books();
    check(original.bookmarks.length===6&&original.folders.length===5,"imported complete 6 links and 5 folders");
    stage("compare-duplicates");
    const view=one('.browser-bookmark-filters option[value="duplicates"]',dialog).parentElement;
    input(view,"duplicates");
    const rows=many(".browser-bookmark-row[data-bookmark-id]",dialog);
    check(rows.length===2,"query, anchor, path case and custom port stayed distinct");
    for(const [name,url,folder] of [["StudioAlpha","https://example.test/first","StudioShare"],["StudioBeta","https://EXAMPLE.test:443/first","StudioExcluded"]]){
      const row=rows.find(el=>one("button",el).textContent===name);
      check(row&&one(".browser-bookmark-url",row).textContent===url&&one("button.browser-bookmark-path",row).title.endsWith(folder),"preserved original "+name);
    }
    one("button.browser-bookmark-path",rows.find(el=>one("button",el).textContent==="StudioBeta")).click();
    check(one('.browser-bookmark-location [aria-current="location"]',dialog).textContent==="StudioExcluded"&&view.value==="original","located precise duplicate folder");
    check(JSON.stringify(await books())===JSON.stringify(original),"duplicate review made no write");
    const choose=async()=>{
      await press(/^(Export HTML|导出 HTML)/);
      const checkFolder=name=>many(".browser-bookmark-export-folders label",dialog).find(el=>el.textContent.endsWith(" / "+name)).querySelector("input");
      checkFolder("StudioNested").click();
      checkFolder("StudioShare").click();
      check(checkFolder("StudioNested").disabled&&checkFolder("StudioEmpty").checked&&!checkFolder("StudioExcluded").checked,"parent covers child once, empty folder included");
      const stats=one('[role="status"]',panel()).textContent;
      check(/3\D+4\D+/.test(stats),"3 folders and 4 selected links");
    };
    stage("export-cancel");
    await choose();
    const exportSelection=()=>press(/^(Export selected folders|导出所选文件夹)$/,panel());
    await exportSelection();
    await idle();
    check(!panel().hidden&&JSON.stringify(original)===JSON.stringify(await books()),"native cancel kept selection and existing library");
    stage("export-write");
    await exportSelection();
    await idle();
    check(panel().hidden&&dialog.textContent.includes("selected.html"),"selected HTML saved");
    stage("export-stale");
    await choose();
    await exportSelection();
    await pause(1300);
    const revised=await books({kind:"save",expectedRevision:original.revision,folders:original.folders,bookmarks:original.bookmarks});
    check(revised.revision===original.revision+1,"external revision advanced with all original entries intact");
    await idle();
    check(/Bookmarks changed; reload before saving|书签已被其他窗口修改，请重新载入后再保存/.test(dialog.textContent),"changed revision prevented replacing existing HTML");
    one(".browser-library-heading button",dialog).click();
    await wait(()=>!dialog.open,"close bookmarks");
    await pause(500);
    await closed(true);
    stage("done");
    return {phase,passed};
  } catch (error) {
    const step=document.documentElement.dataset.studioBrowserStep;
    return {error:step+": "+(error?.message||error),phase,passed};
  }
}
