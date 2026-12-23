// For an isolated copy of the installed Studio on a disposable GitHub Windows runner.
export async function testNotes(phase, root) {
  const checks = [];
  const pass = (ok, label) => {
    if (!ok) throw Error("Notes " + phase + " / " + label);
    checks.push(label);
  };
  const wait = async (fn, label) => {
    for (let n = 0; n < 120; n++) {
      const value = await fn();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 85));
    }
    throw Error("Notes " + phase + " timeout / " + label);
  };
  const one = selector => document.querySelector(selector);
  const shown = element => element?.getClientRects().length && !element.closest("[hidden],.hidden,.plugin-surface-hidden");
  const first = phase === "first";
  pass((first || phase === "restart") && location.hostname === "127.0.0.1" &&
    /[\\/]studio-check-notes[\\/]fixture$/i.test(root) &&
    document.body.dataset.activePlugin === "com.zicode.notes", "isolated workspace");
  const active = await wait(() => window.__picotNative?.target?.workspaceId &&
    window.__picotNative.target.sceneId && window.__picotNative.target, "target");
  const { sceneId, workspaceId } = active;
  const scope = [sceneId, workspaceId];
  const { NotesGateway } = await import(new URL("/native/plugins/notes-gateway.js", location.origin).href);
  const gateway = new NotesGateway({timeoutMs: 8000});
  const book = "Studio offline notes QA";
  const title = "QA 临时备忘";
  const neighborTitle = "QA Neighbor";
  const neighborBody = "Neighbor kept exactly.";
  const initial = "Offline draft A";
  const saved = "# 第二次编辑\n\n离线正文 · **保留** 🔖";
  const filename = "studio-qa-notes.txt";
  const attachmentText = "Studio notes attachment\n合成附件 · 42\n";
  const bytes = new TextEncoder().encode(attachmentText);
  const get = async note => (await gateway.get(...scope, note.notebookId, note.id)).note;
  const list = async () => (await gateway.list(...scope)).snapshot;
  async function select(note) {
    window.dispatchEvent(new CustomEvent("zicode:open-note", {detail: {
      sceneId, workspaceId, notebookId: note.notebookId, noteId: note.id
    }}));
    await wait(() => shown(one(".notes-title-input")) && one(".notes-title-input").value === note.title,"open " + note.title);
    if (!shown(one(".notes-content-input"))) one("button.notes-edit-tab")?.click();
    return wait(() => {
      const text = one(".notes-content-input");
      return shown(text) && text.value === note.content && text;
    }, "editor body " + note.title);
  }
  const starting = await list();
  if (first) {
    pass(starting.notes.length === 0 && !starting.notebooks.some(n => n.title === book), "empty vault");
    const {notebook} = await gateway.createNotebook(...scope, {title:book});
    const {note} = await gateway.create(...scope, notebook.id, {title,content:initial,tags:["NotesFixture"]});
    await gateway.create(...scope, notebook.id, {title:neighborTitle,content:neighborBody});
    const {attachment} = await gateway.uploadAttachment(...scope, note, {
      fileName:filename, mimeType:"text/plain", dataBase64:btoa(String.fromCharCode(...bytes))
    });
    const old = await get(note);
    const editor = await select(old);
    const write = value => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(editor, value);
      editor.dispatchEvent(new Event("input",{bubbles:true}));
    };
    write("First edit · 草稿");
    await wait(() => one(".notes-save-state")?.dataset.saveState === "dirty","first edit");
    const body = saved + "\n\n" + attachment.markdown;
    write(body);
    await wait(() => editor.value === body && one(".notes-save")?.getAttribute("aria-disabled") !== "true","second edit");
    one("button.notes-save").click();
    await wait(async () => (await get(note)).content === body, "committed bytes");
    let rejected;
    try { await gateway.save(...scope, {...old,content:"stale revision"}); }
    catch (e) { rejected = e.code; }
    pass(rejected === "version_conflict" && (await get(note)).content === body,"stale version rejected");
  }
  const snapshot = await list();
  const notebook = snapshot.notebooks.find(n=>n.title===book);
  const rows = snapshot.notes.filter(n=>n.notebookId === notebook?.id);
  pass(!!notebook && rows.length===2, "two test notes");
  const main = await get(rows.find(n=>n.title===title));
  const other = await get(rows.find(n=>n.title===neighborTitle));
  pass(main.content.startsWith(saved+"\n\n") && main.tags.includes("NotesFixture"), "content and tags");
  pass(other.content === neighborBody, "neighbor unchanged");
  await select(other);
  await select(main);
  one("button.notes-preview-tab").click();
  const link = await wait(() => [...document.querySelectorAll("a.notes-attachment-link")].find(n=>shown(n)&&n.dataset.attachmentName===filename),"attachment preview");
  const url = new URL(link.href);
  pass(url.origin === location.origin && url.pathname === "/v2/notes/attachment" &&
    url.searchParams.get("noteId")===main.id && url.searchParams.get("notebookId")===main.notebookId &&
    main.content === saved+"\n\n["+filename+"](/attachments/"+main.id+"/"+url.searchParams.get("attachmentId")+")", "attachment belongs to note");
  link.click();
  await wait(() => one(".attachment-viewer-overlay .attachment-viewer-body")?.textContent===attachmentText, "viewer");
  one(".attachment-viewer-overlay.open .attachment-viewer-close").click();
  await wait(()=>!one(".attachment-viewer-overlay.open"),"viewer closed");
  const response = await fetch(url, {redirect:"error"});
  const actual = new Uint8Array(await response.arrayBuffer());
  pass(response.ok && actual.length===bytes.length && bytes.every((b,i)=>b===actual[i]),"exact attachment bytes");
  one("button.notes-edit-tab").click();
  await wait(() => shown(one(".notes-content-input")) && one(".notes-content-input").value===main.content, "return from preview");
  return {phase,checks,attachmentBytes:actual.length, localOnly:true};
}
