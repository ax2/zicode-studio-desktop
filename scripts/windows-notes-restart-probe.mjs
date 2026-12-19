// The release verifier evaluates this fixed probe only inside its owned Studio shell.
export async function probeNotesRestart(phase, fixture) {
  const title = "QA legacy draft at 8 MiB";
  const neighborTitle = "QA neighboring note";
  const baseline = "Existing saved Notes content stays unchanged.";
  const neighborBody = "Existing neighboring Notes content stays unchanged.";
  const attachmentText = "Synthetic Studio attachment\n中文正文 · 42\n";
  const attachmentName = "qa-notes-reopen.txt";
  const limit = 8 * 1024 * 1024;
  const encode = new TextEncoder();
  const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), byte =>
    byte.toString(16).padStart(2, "0")).join("");
  const require = (condition, reason) => { if (!condition) throw Error(reason); };
  const visible = element => element?.getClientRects().length && !element.closest("[hidden],.hidden,.plugin-surface-hidden");
  async function waitFor(read, label) {
    for (let attempt = 0; attempt < 110; attempt++) {
      const value = await read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(label);
  }
  async function activeNote(reference, expectedTitle) {
    window.dispatchEvent(new CustomEvent("zicode:open-note", { detail: reference }));
    return waitFor(() => {
      if (document.body.dataset.activePlugin !== "com.zicode.notes") return;
      const input = document.querySelector(".notes-title-input");
      return visible(input) && input.value === expectedTitle;
    }, "The saved Notes editor did not open");
  }
  async function editorBody(expected) {
    const editor = () => document.querySelector(".notes-content-input");
    if (!visible(editor())) document.querySelector("button.notes-edit-tab")?.click();
    await waitFor(() => visible(editor()) && editor().value === expected, "The displayed Notes editor body did not match the saved content");
  }
  async function legacyDraft(reference, note) {
    const scope = JSON.stringify([reference.sceneId, reference.workspaceId]);
    const id = JSON.stringify([scope, crypto.randomUUID(), reference.notebookId, reference.noteId]);
    const revision = crypto.randomUUID();
    const draft = { id, revision, scope, updatedAt: new Date().toISOString(), note, title,
      icon: note.icon ?? "", content: "始🔒终", tags: [] };
    const padding = limit - encode.encode(JSON.stringify(draft)).byteLength;
    require(padding > 0, "The legacy draft fixture exceeded the byte budget");
    draft.content = `始${"x".repeat(padding)}🔒终`;
    const plaintext = encode.encode(JSON.stringify(draft));
    require(plaintext.byteLength === limit, "The legacy draft fixture did not reach 8 MiB");
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("zicode-note-drafts-v1", 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("keys");
        request.result.createObjectStore("drafts", { keyPath: "id" }).createIndex("scope", "scope");
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const loadKey = db.transaction("keys").objectStore("keys").get("aes-gcm");
      let key = await new Promise((resolve, reject) => {
        loadKey.onerror = () => reject(loadKey.error);
        loadKey.onsuccess = () => resolve(loadKey.result);
      });
      const isNewKey = !key;
      key ??= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const payload = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
        additionalData: encode.encode(JSON.stringify([id, revision, scope])) }, key, plaintext);
      await new Promise((resolve, reject) => {
        const transaction = db.transaction(["keys", "drafts"], "readwrite", { durability: "strict" });
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = resolve;
        if (isNewKey) transaction.objectStore("keys").put(key, "aes-gcm");
        transaction.objectStore("drafts").put({ id, revision, scope, iv, payload });
      });
    } finally { db.close(); }
    return { scope, revision, plaintextBytes: plaintext.byteLength, draftSha256: await sha256(encode.encode(draft.content)) };
  }

  try {
    const target = await waitFor(() => window.__picotNative?.target?.workspaceId &&
      window.__picotNative.target.sceneId && window.__picotNative.target, "The isolated workspace could not start");
    const { sceneId, workspaceId } = target;
    const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
    require(await invoke("desktop_entry_mode") === "regular", "Expected the normal Studio workspace");
    const gatewayUrl = new URL("/native/plugins/notes-gateway.js", location.origin).href;
    const { NotesGateway } = await import(/* @vite-ignore */ gatewayUrl);
    const gateway = new NotesGateway({ timeoutMs: 7000 });
    const getNote = async ({ notebookId, noteId }) => (await gateway.get(sceneId, workspaceId, notebookId, noteId)).note;
    if (phase === "seed") {
      const { notebook } = await gateway.createNotebook(sceneId, workspaceId, { title: "QA restart fixture" });
      const { note: first } = await gateway.create(sceneId, workspaceId, notebook.id, { title, content: baseline });
      const { note: second } = await gateway.create(sceneId, workspaceId, notebook.id, { title: neighborTitle, content: neighborBody });
      const attachment = (await gateway.uploadAttachment(sceneId, workspaceId, first, {
        fileName: attachmentName, mimeType: "text/plain", dataBase64: btoa(String.fromCharCode(...encode.encode(attachmentText))),
      })).attachment;
      const reference = noteId => ({ sceneId, workspaceId, notebookId: notebook.id, noteId });
      const primary = reference(first.id);
      const stored = await getNote(primary);
      const savedBody = `${baseline}\n\n${attachment.markdown}`;
      await gateway.save(sceneId, workspaceId, { ...stored, content: savedBody });
      const saved = await getNote(primary);
      require(saved.content === savedBody, "The saved note or its attachment link did not persist");
      return { primary, neighbor: reference(second.id), attachmentId: attachment.id, savedBody,
        attachmentSha256: await sha256(encode.encode(attachmentText)), ...await legacyDraft(primary, saved) };
    }

    const { primary, neighbor, revision, scope, attachmentId } = fixture;
    require(primary.sceneId === sceneId && primary.workspaceId === workspaceId, "The candidate opened a different Notes workspace");
    await activeNote(primary, title);
    // Recovery is nested inside the collapsible Data management section.
    // Use the real disclosure controls so the probe also verifies user access.
    const recovery = await waitFor(() => document.querySelector(".notes-nav .notes-nav-section section.ui-card > details"),
      "The Notes recovery control was missing from the sidebar");
    const sidebar = recovery.closest("#sidebar");
    const collapsed = sidebar?.classList.contains("collapsed");
    if (collapsed) document.querySelector("#sidebar-toggle")?.click();
    const section = recovery.closest(".notes-nav-section");
    for (const details of [section, recovery]) {
      if (!details.open) details.querySelector(":scope > summary")?.click();
      await waitFor(() => details.open, "The Notes recovery controls did not expand");
    }
    const recoveryHeading = await waitFor(() => [...recovery.querySelectorAll("article h3")].find(heading =>
      heading.textContent === title), "The full legacy draft was missing from the real Notes recovery list");
    recoveryHeading.scrollIntoView({ block: "nearest" });
    await waitFor(() => visible(recoveryHeading), "The recovered draft was not visible in the Notes recovery list");
    if (collapsed) document.querySelector("#sidebar-toggle")?.click();
    const recovered = await waitFor(async () => {
      const result = await invoke("note_draft_storage", { request: { kind: "list", scope } });
      const draft = result.drafts.find(row => row.revision === revision);
      return draft && { draftSha256: await sha256(encode.encode(draft.content)), compactKey: draft.id.startsWith("webview-v1:"), unreadable: result.unreadable };
    }, "Fixed Windows storage never returned the full 8 MiB legacy draft");
    const before = await getNote(primary);
    require(before.content === fixture.savedBody, "The legacy recovery changed the saved note or its attachment link");
    await editorBody(fixture.savedBody);

    const preview = await waitFor(() => document.querySelector("button.notes-preview-tab"), "Notes preview was missing");
    preview.click();
    const attachmentUrl = gateway.attachmentUrl(sceneId, workspaceId, before, attachmentId);
    const link = await waitFor(() => [...document.querySelectorAll("a.notes-attachment-link")].find(item =>
      item.href === attachmentUrl && visible(item)), "The saved attachment link did not open from Notes preview");
    link.click();
    await waitFor(() => document.querySelector(".attachment-viewer-overlay .attachment-viewer-body")?.textContent === attachmentText,
      "The actual Notes attachment viewer did not show the complete text");
    document.querySelector(".attachment-viewer-overlay .attachment-viewer-close")?.click();
    const response = await fetch(attachmentUrl, { redirect: "error" });
    require(response.ok, "The stored attachment bytes did not reopen");
    const attachmentSha256 = await sha256(await response.arrayBuffer());
    await activeNote(neighbor, neighborTitle);
    await editorBody(neighborBody);
    const neighborUnchanged = (await getNote(neighbor)).content === neighborBody;
    return { ...recovered, attachmentSha256, neighborUnchanged, attachmentViewer: true, savedBodyUnchanged: true };
  } catch (error) { return { error: String(error?.message ?? error) }; }
}
