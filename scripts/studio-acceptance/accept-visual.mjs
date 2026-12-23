export async function testVisual(phase, root) {
  const report = { phase, checks: [] };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  function mark(step) {
    document.documentElement.dataset.studioVisualStep = step;
    report.step = step;
  }
  function check(ok, label) {
    if (!ok) throw Error(label);
    report.checks.push(label);
  }
  async function wait(check, label, timeout = 30000) {
    const end = Date.now() + timeout;
    do {
      const v = check();
      if (v) return v;
      await delay(40);
    } while (Date.now() < end);
    throw Error("Timeout waiting for " + label);
  }
  const txt = e => e?.textContent?.trim() ?? "";
  const all = (e, selector) => [...(e?.querySelectorAll(selector) ?? [])];
  const shown = e => e?.isConnected && e.getClientRects().length > 0 && !e.closest("[hidden],.hidden,.plugin-surface-hidden");
  const button = (e, re) => all(e, "button").find(b => re.test(txt(b)) && shown(b) && !b.disabled);
  async function click(fn, label) {
    const el = await wait(() => {
      const el=fn();
      return el && !el.disabled && shown(el) && el;
    },label);
    el.click();
    await delay(20);
  }
  async function expand(el) {
    if (!el.open) await click(() => el.querySelector(":scope > summary"), "expand details");
    await wait(() => el.open, "expanded details");
  }
  const nav = () => all(document, ".visual-assets-shell .visual-assets-nav").find(shown);
  const lib = () => nav()?.closest(".visual-assets-shell")?.querySelector(".visual-assets-library");
  const tiles = () => all(lib(), ".visual-assets-grid > figure.visual-assets-tile");
  const title = tile => txt(tile.querySelector("figcaption"));
  const card = name => tiles().find(tile=>title(tile)===name);
  const sheet = () => lib()?.querySelector(".visual-contact-sheet");
  const scan = () => lib()?.querySelector(".asset-copy-review");
  const repair = () => lib()?.querySelector(".visual-assets-relink");
  const countImages = () => tiles().filter(tile=>tile.querySelector(".visual-assets-tile-image img")?.naturalWidth > 0).length;
  const tagged = () => button(card("alias.png"),/^StudioQA77$/);
  async function loaded(count) {
    await wait(() => tiles().length===count && button(lib(),/^(Import images|导入图片)$/), "loaded "+count+" images", 90000);
    await wait(() => tiles().every(t=>t.querySelector(".visual-assets-tile-image img")?.naturalWidth>0 ||
        /missing|unavailable|not be opened|不存在|无法打开|不可用|offline|离线/i.test(txt(t.querySelector(".visual-assets-placeholder")))), "previews settled", 60000);
  }
  async function duplicate(missing, recovered=false) {
    mark(missing?"duplicates-missing":recovered?"duplicates-recovered":"duplicates-initial");
    const panel=await wait(scan, "duplicate review");
    await expand(panel);
    const start=()=>button(panel,/^(Check originals|核对原件)$/);
    if (phase==="first") {
      const watch=new MutationObserver(()=>{
        const cancel=button(panel,/^(Cancel scan|取消扫描)$/);
        if(cancel) {
          watch.disconnect();
          cancel.click();
        }
      });
      try {
        watch.observe(panel,{childList:true,subtree:true,characterData:true});
        await click(start, "start then cancel");
        await wait(()=>/Scan cancelled|扫描已取消/.test(txt(panel)), "cancellation", 7000);
        check(!panel.querySelector("details"), "cancelled scan leaves no results");
      } finally { watch.disconnect(); }
    }
    await click(start,"check originals");
    await wait(()=>panel.querySelector("details"),"duplicate groups");
    const groups = all(panel,":scope > details");
    check(groups.length===(missing?2:1), "one content group, separate unavailable list "+Number(missing));
    if (missing) {
      await expand(groups[0]);
      await wait(()=>groups[0].querySelector("li"),"missing entry");
      check(all(groups[0],"li").length===1 && /alias\.png/.test(txt(groups[0])) &&
        /missing|不存在/i.test(txt(groups[0])), "missing copy is identified independently");
    }
    const group=groups.at(-1);
    await expand(group);
    await wait(()=>all(group,"li").length===2,"two entries in one content group");
    const rows=all(group,"li");
    const linked=rows.find(r=>txt(r.querySelector("strong bdi"))==="alias.png");
    const managed=rows.find(r=>txt(r.querySelector("strong bdi"))==="same.png");
    check(Boolean(linked && managed && /Library copy|图库副本/.test(txt(managed)) &&
      /Linked original|外部原件/.test(txt(linked))), "same-name different file excluded, exact duplicate sources distinguished");
    check(txt(linked).includes("StudioQA77") && !txt(managed).includes("StudioQA77"), "annotations stay with the linked copy");
    check(txt(linked).includes(recovered?"copy-b.png":"alias.png") && !txt(group).toLowerCase().includes(root.toLowerCase()), "relative source location");
  }
  async function chooseSheet(names) {
    await click(()=>button(sheet(),/^(Create contact sheet|制作联系表)$/), "start contact sheet");
    for(const name of names) {
      await click(()=>card(name)?.querySelector('label input[type="checkbox"]'),"select "+name);
    }
    const order=all(sheet(), "button[title] bdi").map(txt);
    check(order.length===names.length && names.every((n,i)=>order[i]===(i+1)+" · "+n), "numbered selection order");
    await click(()=>button(sheet(),/^(Preview contact sheet|预览联系表)$/),"preview contact sheet");
  }
  async function saveSheet() {
    mark("sheet-preview");
    await chooseSheet(["tall.png","alpha.png","same.png"]);
    const img=await wait(()=>sheet()?.querySelector("img"),"preview PNG");
    await img.decode();
    check(img.naturalWidth===768 && img.naturalHeight===288, "sheet dimensions");
    const canvas=document.createElement("canvas");
    canvas.width=768;canvas.height=288;
    const ctx=canvas.getContext("2d",{willReadFrequently:true});
    ctx.drawImage(img,0,0);
    const at=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
    const close=(rgba,r,g,b)=>[r,g,b,255].every((n,i)=>Math.abs(rgba[i]-n)<6);
    const matte=(x,y)=>close(at(x,y),239,243,248);
    check(close(at(128,128),16,172,64) && matte(32,128),"first cell green portrait");
    check(close(at(384,128),127,145,242), "second cell blue transparency on matte");
    check(close(at(640,128),224,32,48) && matte(640,32),"third cell red landscape");
    const digits=[["010","110","010","010","111"],["111","001","111","100","111"],["111","001","111","001","111"]];
    check(digits.every((g,i)=>g.every((row,r)=>[...row].every((bit,c)=>
      close(at(256*i+130+c*4+1,256+r*4+1),25,46,79)===(bit==="1")))), "raster numbering 01 to 03");
    const bytes=Uint8Array.from(atob(img.src.split(",")[1]),c=>c.charCodeAt(0));
    report.previewSHA256=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)), n=>n.toString(16).padStart(2,"0")).join("");
    for(const [step,message] of [
      ["save-cancel", /Save cancelled|已取消保存/],
      ["save-occupied",/File already exists|文件已存在/],
      ["save-sheet",/Contact sheet saved|联系表已保存/]]) {
      mark(step);
      await click(()=>sheet()?.querySelector("button.ui-button--primary"),step);
      await wait(()=>{
        const status=txt(sheet()?.querySelector('[role="status"]'));
        if (message.test(status)) return true;
        if (/Contact sheet saved|联系表已保存/.test(status)) throw Error("Unexpected save instead of "+step);
        if (/Could not prepare or save|无法生成或保存/.test(status)) throw Error("Save rejected by the host");
        return false;
      },step+" result",90000);
      check(sheet()?.querySelector("img")?.src===img.src, step+" retains preview");
    }
    await click(()=>button(sheet(),/^(Exit selection|退出选择)$/),"exit contact sheet");
  }
  async function relink(apply) {
    mark(apply?"relink-apply":"relink-cancel");
    const pane=await wait(repair, "batch relink");
    await expand(pane);
    await click(()=>button(pane,/^(Choose replacement images|选择新位置的图片)$/),"start picker");
    await wait(()=>pane.querySelector("select"), "candidate file preview",90000);
    const row = name=>all(pane, "div.ui-toolbar").find(r=>txt(r.querySelector(":scope > bdi")).endsWith(" · "+name));
    check(/Same name, different content|同名但内容不同/.test(txt(row("same.png"))) && !row("same.png").querySelector("select"),"same-name different content cannot be applied");
    check(/No matching original|未找到匹配原件/.test(txt(row("lost.png"))), "missing candidate indicated");
    check(all(pane,"select").length===2 && all(pane,"select").every(s=>s.value==="") &&
      pane.querySelector("button.ui-button--primary")?.disabled, "no implicit replacement");
    check(row("alias.png")?.querySelector("select")?.options.length===3,"two exact candidates for alias");
    for(const [asset,file] of [["alias.png","copy-b.png"],["single.png","single-new.png"]]) {
      const dropdown=row(asset)?.querySelector("select");
      const option=all(dropdown,"option").find(o=>txt(o)===file);
      if (!option) throw Error("Missing replacement option "+file);
      dropdown.value=option.value;
      dropdown.dispatchEvent(new Event("change",{bubbles:true}));
      await wait(()=>txt(row(asset).querySelector("bdi:last-child")).includes(file),"selected "+file);
    }
    if(!apply) {
      await click(()=>button(pane,/^(Cancel|取消)$/),"cancel batch");
      await wait(()=>button(pane,/^(Choose replacement images|选择新位置的图片)$/), "cleared choices");
      check(!pane.querySelector("select") && countImages()===3,"batch cancellation keeps originals offline");
      return;
    }
    await click(()=>button(pane,/^(Confirm reconnection|确认更新引用) · 2$/),"explicit confirmation of two references");
    await wait(()=>/References updated · 2|已更新引用 · 2/.test(txt(lib())),"two references updated");
    await loaded(7);
  }
  try {
    if(!["first","restart","verified"].includes(phase) || !root)throw Error("Unknown visual fixture");
    mark("open-library");
    await click(()=>button(nav(),/^(Materials and library|素材与图库)$/), "materials and library");
    await wait(()=>sheet() && scan() && button(lib(),/^(Import images|导入图片)$/), "ready visual library");
    if(phase==="first") {
      check(tiles().length===0 && /Import an image to start|导入图片，开始建立/.test(txt(lib())), "clean isolated profile");
      mark("import-managed");
      await click(()=>button(lib(),/^(Import images|导入图片)$/),"import files");
      await loaded(3);
      check(countImages()===3,"three managed images");
      mark("import-linked");
      await click(()=>button(lib(),/^(Reference images|引用图片)$/),"reference files");
      await loaded(7);
      check(tiles().filter(t=>title(t)==="same.png").length===2 && countImages()===7, "all seven originals loaded, including identical names");
      mark("tag");
      await click(()=>card("alias.png")?.querySelector("[data-edit-asset-tags]"),"edit tags");
      const input=await wait(()=>card("alias.png")?.querySelector("form input[maxlength]"),"tag editor");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,"StudioQA77");
      input.dispatchEvent(new Event("input",{bubbles:true}));
      await click(()=>button(card("alias.png"),/^(Save tags|保存标签)$/),"save tag");
      await wait(tagged,"persisted tag");
      await loaded(7);
      await duplicate(false);
      await saveSheet();
    } else {
      await loaded(7);
      check(!!tagged(), "tag retained across restart");
      if (phase==="restart") {
        check(countImages()===3,"all four linked originals offline");
        await duplicate(true);
        mark("sheet-missing");
        await chooseSheet(["alpha.png","lost.png"]);
        await wait(()=>/Image 2 is unavailable|第 2 张图片不可用/.test(txt(sheet())),"missing original in position two");
        check(!sheet().querySelector("img") && !!button(sheet(),/^(Preview contact sheet|预览联系表)$/), "no save from missing source");
        await click(()=>button(sheet(),/^(Exit selection|退出选择)$/),"exit contact sheet");
        await relink(false);
        await relink(true);
      }
      check(countImages()===5 && !!tagged() && ["alias.png","single.png"].every(n=>card(n)?.querySelector(".visual-assets-tile-image img")) &&
        !card("lost.png")?.querySelector(".visual-assets-tile-image img"),"only chosen references reconnected, tags retained");
      await duplicate(false,true);
    }
    mark("done");
    return report;
  } catch (err) {
    return {...report,error:"Visual "+phase+" "+report.step+" failed: "+err.message};
  }
}
