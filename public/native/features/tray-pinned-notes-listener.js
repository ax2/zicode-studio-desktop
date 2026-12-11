export async function setupTrayPinnedNotesListener({
  window,
  readEntryMode,
  getTarget,
  activateNotes,
  openPinnedNote,
  onError,
}) {
  // Notes works without Pi. A regular desktop window can be backed by
  // the tools runtime while actual Explorer tool windows are a separate mode.
  if (!window || (await readEntryMode().catch(() => null)) !== "regular") return null;
  let active = true;
  const unlisten = await window.listen("studio-open-pinned-note", ({ payload }) => {
    const current = () => {
      const target = getTarget();
      return active && target?.workspaceId && payload?.workspaceId === target.workspaceId &&
        payload.sceneId === (target.sceneId ?? "programming");
    };
    if (!current() || typeof payload.id !== "string" || typeof payload.notebookId !== "string") return;
    void activateNotes().then((activated) => {
      if (activated && current()) return openPinnedNote(payload);
    }).catch(onError);
  }).catch(() => null);
  if (!unlisten) return null;
  return () => {
    active = false;
    unlisten();
  };
}
