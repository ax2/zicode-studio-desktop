// Host favorites contain at most 512 identities. Disabled entries still occupy
// directory pages, so read only as far as the menu (or requested identity) needs.
const QUICK_TOOL_LIMIT = 8;

export function loadQuickToolFavorites(api, owner, isCurrent, selectedId) {
  return readFavorites(api, owner, isCurrent, selectedId, false);
}

// Review all current favorites, even disabled ones. Only the first enabled
// entries across every plugin have a shortcut in the launcher and tray.
export async function loadUpgradeFavorites(api, owner, isCurrent) {
  const page = await readFavorites(api, owner, isCurrent, null, true);
  if (!page) throw new Error("quick_tools_snapshot_changed");
  let enabled = 0;
  return page.items.map(tool => ({ ...tool, quick: tool.enabled && ++enabled <= QUICK_TOOL_LIMIT }));
}

async function readFavorites(api, owner, isCurrent, selectedId, reviewAll) {
  let offset = 0, revision = null, accessRevision = null;
  const items = [], seen = new Set();
  while (isCurrent()) {
    const page = await api.searchTools(owner.sceneId, {
      workspaceId: owner.workspaceId, view: "favorites", query: "", offset, revision,
      ...(offset ? { accessRevision } : {}), includeViewOperations: true,
    });
    if (!isCurrent()) return null;
    if (offset && (page.revision !== revision || page.accessRevision !== accessRevision)) {
      throw new Error("quick_tools_snapshot_changed");
    }
    revision = page.revision; accessRevision = page.accessRevision;
    for (const tool of page.items) {
      if ((!tool.enabled && !reviewAll) || seen.has(tool.accessId)) continue;
      seen.add(tool.accessId);
      if (selectedId) {
        if (tool.accessId === selectedId) return { items: [tool], revision };
      } else {
        items.push(tool);
        if (!reviewAll && items.length === QUICK_TOOL_LIMIT) return { items, revision };
      }
    }
    const next = page.nextOffset;
    if (next === null || next === undefined) return { items, revision };
    if (!Number.isSafeInteger(next) || next <= offset || next >= 512 ||
        !page.items.length || typeof revision !== "string" || !revision.length ||
        !Number.isSafeInteger(accessRevision) || accessRevision < 0) {
      throw new Error("quick_tools_page_invalid");
    }
    offset = next;
  }
  return null;
}
