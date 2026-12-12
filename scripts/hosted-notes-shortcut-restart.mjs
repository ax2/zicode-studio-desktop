export async function probeShortcutRestart(phase, expectLegacy) {
  const { workspaceId, sceneId } = window.__picotNative.target;
  const { NotesGateway } = await import(new URL("/native/plugins/notes-gateway.js", location.origin).href);
  if (typeof window.__zicodeHostFetch !== "function") throw Error("Missing desktop Host transport");
  const gateway = new NotesGateway({ fetchImpl: window.__zicodeHostFetch, timeoutMs: 7500 });
  const check = (value, message) => { if (!value) throw Error(message); };
  const wait = async (read, reason) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(reason);
  };
  const key = JSON.stringify([sceneId, workspaceId]);
  const legacy = async (seed) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("zicode-note-shortcuts-v1", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("workspaces");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("workspaces", seed ? "readwrite" : "readonly", { durability: "strict" });
        const store = tx.objectStore("workspaces");
        const req = seed ? store.add(seed, key) : store.get(key);
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  };
  const { snapshot } = await gateway.list(sceneId, workspaceId);
  const ref = title => {
    const matches = snapshot.notes.filter(note => note.title === title);
    check(matches.length === 1, "Expected the exact synthetic shortcut original");
    const { notebookId, id } = matches[0];
    return { notebookId, id };
  };
  const pin = ref("QA Tray tail");
  const recent = ref("QA Tray promoted");
  const anchor = ref("QA Tray starting point");
  const seed = { version: 1, pinned: [pin], recent: [recent] };
  const has = (list, target) => list.some(n => n.notebookId === target.notebookId && n.id === target.id);
  const read = async () => (await gateway.shortcuts(sceneId, workspaceId, { kind: "read" })).shortcuts;
  let storageFailure = null;
  if (phase === "legacy") {
    const stored = await read();
    check(!has(stored.pinned, pin) && !has(stored.recent, recent), "Legacy sample was already in fixed storage");
    check(stored.pinned.length === 2 && has(stored.recent, anchor), "Original tray pins and recent missing");
    try { await legacy(seed); }
    catch (err) {
      if (err.name !== "UnknownError") throw err;
      const estimate = await navigator.storage.estimate().catch(() => null);
      storageFailure = {
        backingStore: /backing store/i.test(err.message),
        quotaMiB: estimate ? Math.floor(estimate.quota / 1048576) : null,
        canList: await indexedDB.databases().then(() => true, () => false),
      };
      expectLegacy = false;
    }
  } else {
    const button = await wait(() => document.querySelector('button[data-plugin-id="com.zicode.notes"]'), "Missing Notes entry");
    button.click();
    await wait(() => document.body.dataset.activePlugin === "com.zicode.notes", "Notes did not activate");
    const list = await wait(() => document.querySelector(".notes-shortcut-list"), "Missing Notes shortcuts");
    const details = list.closest("details");
    if (details && !details.open) details.querySelector("summary")?.click();
    const row = (title, pinned) => [...list.querySelectorAll(".notes-shortcut-row")].find(item =>
      (item.dataset.pinned === "true") === pinned &&
      item.querySelector(".notes-nav-item-label")?.textContent === title && item.getClientRects().length);
    await wait(() => (!expectLegacy || (row("QA Tray tail", true) && row("QA Tray promoted", false))) &&
      row("QA Tray starting point", false), "Legacy and current shortcuts did not render together");
    const stored = await read();
    check(stored.pinned.length === (expectLegacy ? 3 : 2) && has(stored.pinned, pin) === expectLegacy && has(stored.recent, recent) === expectLegacy && has(stored.recent, anchor),
      "Fixed storage did not retain the migrated and current shortcuts");
    const twinPaths = [...list.querySelectorAll('[data-pinned="true"] .notes-shortcut-open')]
      .filter(b => b.querySelector(".notes-nav-item-label")?.textContent === "QA Tray Twin").map(b => b.title);
    check(new Set(twinPaths).size === 2, "Same-title notebook shortcuts did not survive the restart");
    for (const [note, expected] of [[pin, "QA tray body tail"], [recent, "QA tray body promoted"],
      [anchor, "QA tray anchor, never pinned / edited before tray close 中文"]]) {
      const answer = await gateway.get(sceneId, workspaceId, note.notebookId, note.id);
      check(answer.note.content === expected, "Shortcut original bytes changed");
    }
  }
  const old = expectLegacy ? await legacy() : null;
  if (phase === "reopen") check(!old, "New port unexpectedly inherited the old IndexedDB source");
  else if (expectLegacy) check(JSON.stringify(old) === JSON.stringify(seed), "Legacy source was not retained");
  return { phase, port: location.port, legacyExpected: expectLegacy, legacyAvailable: !!old, verified: true, storageFailure,
    identity: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
      new TextEncoder().encode(JSON.stringify([key, pin, recent, anchor]))))).map(b => b.toString(16).padStart(2, "0")).join("") };
}
