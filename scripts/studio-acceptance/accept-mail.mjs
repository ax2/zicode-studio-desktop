// Installed Studio mail acceptance. Only use with a disposable --isolated-profile.
export async function testMail(phase) {
  const passed = [];
  const assert = (ok, name) => { if (!ok) throw Error("mail " + phase + ": " + name); };
  const check = (ok, name) => { assert(ok, name); passed.push(name); };
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(read, name) {
    for (let n = 0; n < 160; n++) {
      const result = read();
      if (result) return result;
      await pause(40);
    }
    throw Error("mail " + phase + ": timeout " + name);
  }
  const find = selector => document.querySelector(selector);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const ready = field => field && !field.matches(":disabled,[aria-disabled=true]") && field;
  const get = (selector, i=0) => until(()=>ready(all(selector)[i]),selector + "[" + i + "]");
  const tap = async (selector, i=0) => {
    const target = await get(selector, i);
    target.click();
    await pause(46);
  };
  const change = async (selector, value, index=0) => {
    const target = await get(selector, index);
    const option = target instanceof HTMLSelectElement;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target),"value").set.call(target,value);
    target.dispatchEvent(new Event(option ? "change" : "input", { bubbles:true }));
    await pause(40);
    assert(target.value === value,"edit " + selector);
  };
  const call = request => globalThis.__TAURI__.core.invoke("mail_local",{request});
  const gmail = (accountId,kind) => globalThis.__TAURI__.core.invoke("mail_gmail",{accountId,request:{kind}});
  const address = key => "mailprobe-" + key.toLowerCase() + "@example.test";
  const accounts = () => call({kind:"accounts"});
  const owner = (rows,key) => rows.find(x=>x.address === address(key));
  const signatures = key => ({newMessage:"New " + key, reply:"Reply " + key});
  const signed = value => "\n\n-- \n" + value;
  const manual = key => "Handwritten " + key + "\n\n-- \nEdited " + key;
  const viewName = "October fixture";
  const filters = {sender:"fixture@example.test",folder:"INBOX",start:"2026-10-01",end:"2026-10-31"};
  const drafts = account => call({kind:"drafts",account});
  const views = account => call({kind:"searchViews",account,action:{kind:"list"}}).then(x=>x.views);
  const pending = account => call({kind:"stars",account,action:{kind:"list"}});
  const findMatches = account => call({kind:"filteredSearch",account,filters,query:"",offset:0}).then(x=>x.items);
  const assertView = async (account, name) => {
    const saved = await views(account);
    const v = saved[0];
    check(saved.length === 1 && v.name === name && Object.keys(v).sort().join() === "filters,id,name" &&
      Object.keys(v.filters).length===4 && Object.entries(filters).every(([key,value])=>v.filters[key]===value),
      "search definition contains only sender, folder and dates: "+name);
    return v.id;
  };
  try {
    assert(["setup","first","restart"].includes(phase), "unexpected phase");
    if (phase === "setup") {
      assert((await accounts()).length === 0, "expected empty isolated mailbox");
      for(const key of ["A","B"]) {
        const {id} = await call({kind:"add", provider:"gmail", address:address(key)});
        if (key==="A") await call({kind:"setDefaultAccount", account:id});
        await gmail(id,"cachedLabels");
      }
      await call({kind:"writePreferences", autoDownloadMessageBody:false, autoMarkRead:false});
      check((await accounts()).length === 2,"empty profile and two synthetic local accounts");
      return { phase, passed };
    }
    const rows = await accounts();
    assert(rows.length === 2 && ["A","B"].every(key=>owner(rows,key)?.provider==="gmail"),"isolated accounts");
    const a = owner(rows,"A").id, b = owner(rows,"B").id;
    for (const {id} of rows) {
      const status = await gmail(id,"status").catch(()=>null);
      assert(!status?.connected && !status?.send && !status?.modify,"unexpected mailbox grant");
    }
    const scoped = ".mail-search-form > .mail-search-filters select";
    const query = ".mail-search-form input[type=search]";
    const hits = ".mail-search-star-row";
    const viewToggle = ".mail-search-views > button";
    const picker = ".mail-view-actions > select";
    const manage = ".mail-view-management button";
    const confirm = ".mail-view-confirm button.ui-button--primary";
    const compose = ".mail-workspace-actions button:has([data-mail-icon=compose])";
    const editor = ".mail-signature-editor";
    const body = "#studio-mail-compose-body";
    const draftSave = ".mail-workspace-drafts fieldset > label:has("+body+") + button";
    const title = ".mail-workspace-drafts fieldset > label > input";
    const inbox = ".mail-directory-account";
    const openAccount = async key => {
      const selector = inbox + '[title="' + address(key) + '"]';
      if (!(await get(selector)).hasAttribute("aria-current")) await tap(selector);
      await until(()=>find(selector + '[aria-current="true"]'),"switch to "+key);
      await until(()=>find(editor + " summary")?.textContent.includes(address(key)),"correct draft owner "+key);
    };
    const search = async account => {
      if (!find(".mail-search-form") || find(".mail-search-form").closest("[hidden]")) {
        const searchButton = ".mail-workspace-actions button:has([data-mail-icon=search]),.mail-workspace-inbox:not([hidden]) button:has([data-mail-icon=search])";
        await tap(searchButton);
      }
      await until(()=>find(query) && !find(query).closest("[hidden]"),"search visible");
      if ((await get(scoped)).value!==account) await change(scoped,account);
    };
    const openViews = async () => {
      if ((await get(viewToggle)).getAttribute("aria-expanded") !== "true") await tap(viewToggle);
      await until(()=>find(".mail-view-editor") && !find(".mail-view-editor small[role=status]"),"saved view panel");
    };
    const selectView = async name => {
      await openViews();
      const value = await until(()=>all(picker+" option").find(o=>o.textContent===name)?.value,"saved view "+name);
      await change(picker,value);
      await get(manage);
    };
    const runView = async () => {
      await tap(manage,0);
      await until(()=>find(hits+" strong")?.textContent==="Probe A target","saved search matching cached message");
      check(all(hits).length===1 && find(query).value==="" && all(scoped)[1].value==="INBOX", "excluded wrong account, sender, date and folder");
    };
    const saveDraft = async (account,subject,expected) => {
      await tap(draftSave);
      await until(()=>find(".mail-workspace-drafts .mail-list button[aria-pressed=true]")?.textContent===subject &&
        !find(body)?.matches(":disabled") && find(draftSave)?.disabled,"draft saved");
      const draft = (await drafts(account)).find(item=>item.subject===subject);
      check(draft?.body===expected,"native draft round trip "+subject);
      const review = await until(()=>find(".mail-workspace-drafts fieldset > section > button[aria-expanded=false]"),"unconfigured review");
      assert(review.disabled, "send must remain disabled");
    };
    await until(()=>find(".mail-local") && all(inbox).length===2,"two mailboxes in desktop");
    await openAccount("A");
    const direct = await findMatches(a);
    check(direct.length===1 && direct[0].id==="Atarget","native cached filter");
    if (phase==="first") {
      await search(a);
      await change(query,"NotSaved-search-text");
      await change(scoped,filters.folder,1);
      await openViews();
      const filterInputs = ".mail-view-editor .mail-search-filters input";
      await change(filterInputs,filters.sender);
      await change(filterInputs,filters.start,1);
      await change(filterInputs,filters.end,2);
      await tap(".mail-view-actions > button");
      await change(".mail-view-confirm input", viewName);
      await tap(confirm);
      await get(manage);
      await assertView(a,viewName);
      check((await views(b)).length===0,"second account cannot see first account search");
      await runView();
      await tap(hits+" .mail-star");
      await until(()=>find(hits+" .mail-star-retry"),"unsynced star visible");
      const staged = await pending(a);
      check(staged.length===1 && staged[0].id==="Atarget" && staged[0].starred && !(await pending(b)).length,
        "offline star scoped to one account");
      await tap(hits+" .mail-star-retry");
      await until(()=>find(hits+" .mail-star-retry"),"star retry");
      const afterRetry = await pending(a);
      check(afterRetry.length===1 && afterRetry[0].revision===staged[0].revision,"retry kept one pending revision");
      await tap(".mail-star-filters button",0);
      await until(()=>all(hits+" strong").length===2, "cross-label stars");
      check(all(hits+" strong").map(x=>x.textContent).sort().join()==="Probe A archive,Probe A target","cross-label filter included exactly both stars");
      for (const key of ["A","B"]) {
        const account = owner(rows,key).id;
        await openAccount(key);
        await tap(compose);
        await until(()=>!find(body)?.closest("[hidden]"),"compose visible");
        if (!find(editor).open) await tap(editor+" summary");
        const sig = signatures(key);
        await change(editor+" textarea",sig.newMessage,0);
        await change(editor+" textarea",sig.reply,1);
        await tap(editor+" > button");
        await until(()=>all(editor+" pre").length===2,"signature preview");
        check(all(editor+" pre").map(x=>x.textContent).join() === [sig.newMessage,sig.reply].map(x=>signed(x).trimStart()).join(),
          "signature preview "+key);
        await tap(compose);
        await until(()=>find(body)?.value===signed(sig.newMessage),"new message "+key);
        await tap(compose);
        check(find(body).value===signed(sig.newMessage),"one new signature "+key);
        await change(title,"reader@example.test");
        await change(title,"Draft "+key,1);
        await change(body,manual(key));
        await saveDraft(account,"Draft "+key,manual(key));
      }
      for(const key of ["A","B"]) {
        const account = owner(rows,key).id;
        await search(account);
        await change(query,"Probe "+key+" target");
        await tap(".mail-search-query button[type=submit]");
        await until(()=>find(hits+" strong")?.textContent==="Probe "+key+" target","cached reply source "+key);
        await tap(hits+" > button");
        await until(()=>all(".mail-local article").some(node=>node.textContent.includes("Private synthetic body "+key+"target")),
          "read cached native body "+key);
        await tap(".mail-local article:has(h3) button:has([data-mail-icon=reply])");
        const expected = signed(signatures(key).reply);
        await until(()=>find(body)?.value===expected && !find(body).closest("[hidden]"),"reply signature "+key);
        check(find(editor+" summary").textContent.includes(address(key)) && all(title)[0].value==="fixture@example.test",
          "reply belongs to source mailbox "+key);
        await saveDraft(account,"Re: Probe "+key+" target",expected);
      }
    } else {
      await assertView(a,viewName);
      await search(a);
      await selectView(viewName);
      await tap(manage,1);
      await change(".mail-view-confirm input","Renamed fixture");
      await tap(confirm);
      await get(manage);
      await assertView(a,"Renamed fixture");
      await runView();
      await until(()=>find(hits+" .mail-star-retry") && find(hits+" .mail-star")?.getAttribute("aria-pressed")==="true","unsynced star restored");
      await tap(hits+" .mail-star");
      await until(()=>find(hits+" .mail-star-retry") && find(hits+" .mail-star")?.getAttribute("aria-pressed")==="false","unstar after restart");
      const staged = await pending(a);
      check(staged.length===1 && staged[0].id==="Atarget" && staged[0].starred===false,"single pending unstar after restart");
      await selectView("Renamed fixture");
      await tap(manage,2);
      await tap(confirm);
      await until(()=>!find(picker) && !find(".mail-view-confirm"),"deleted saved view");
      check((await views(a)).length===0 && (await findMatches(a))[0]?.id==="Atarget","deleting only the view retained mail");
      for(const key of ["A","B"]) {
        await openAccount(key);
        await tap(compose);
        const sig=signatures(key);
        await until(()=>find(body)?.value===signed(sig.newMessage),"saved signature after restart "+key);
        for (const [subject,expected] of [["Draft "+key,manual(key)],["Re: Probe "+key+" target",signed(sig.reply)]]) {
          const row = await until(()=>all(".mail-workspace-drafts .mail-list button").find(x=>x.textContent===subject && ready(x)),"reopened "+subject);
          row.click();
          await until(()=>find(body)?.value===expected, "reopened draft text "+subject);
          check(all(title)[1].value===subject,"reopened without overwriting text or repeating signature "+subject);
        }
      }
      // A throwaway third account keeps both accepted mailboxes and their drafts intact.
      const temp = await call({kind:"add", provider:"gmail",address:"mailprobe-retired@example.test"});
      await call({kind:"searchViews",account:temp.id,action:{kind:"save",name:"Removed fixture",filters}});
      await call({kind:"removeAccount",account:temp.id,confirmDrafts:false});
      for (const operation of [views, findMatches]) {
        let denied=false;
        try { await operation(temp.id); } catch (error) { denied=String(error).includes("mail_account_not_found"); }
        check(denied,"removed account rejected "+operation.name);
      }
    }
    return { phase, passed, delivery:"unavailable on isolated accounts, no send attempted" };
  } catch (error) {
    return { phase, passed, error:String(error?.message ?? error).slice(0,160) };
  }
}
