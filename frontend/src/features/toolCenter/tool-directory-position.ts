type DirectoryPosition = {
  offset: number;
  index: number;
  accessId: string;
  neighbors: string[];
  host: HTMLElement;
  top: number;
  controlTop: number;
};

function scrollHost(element: HTMLElement): HTMLElement {
  const document = element.ownerDocument;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflow = getComputedStyle(parent).overflowY;
    if (parent.scrollHeight > parent.clientHeight && (overflow === "auto" || overflow === "scroll")) return parent;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export function captureToolDirectoryPosition(
  trigger: HTMLButtonElement, items: { accessId: string }[], index: number, offset: number,
): DirectoryPosition {
  const host = scrollHost(trigger);
  const neighbors = items
    .map((item, position) => ({ id: item.accessId, distance: Math.abs(position - index), position }))
    .filter(item => item.position !== index)
    .sort((a, b) => a.distance - b.distance || b.position - a.position)
    .map(item => item.id);
  return {
    offset, index, neighbors, accessId: items[index].accessId, host,
    top: host.scrollTop,
    controlTop: trigger.getBoundingClientRect().top - host.getBoundingClientRect().top,
  };
}

export function restoreToolDirectoryPosition(
  directory: HTMLElement, position: DirectoryPosition, search: HTMLInputElement | null,
): void {
  const controls = [...directory.querySelectorAll<HTMLButtonElement>("[data-directory-tool]:not(:disabled):not([aria-disabled=true])")];
  const byId = new Map(controls.map(control => [control.dataset.directoryTool, control]));
  const original = byId.get(position.accessId);
  const neighbor = position.neighbors.map(id => byId.get(id)).find(control => control);
  const target = original ?? neighbor ?? controls[Math.min(position.index, controls.length - 1)] ?? search;
  if (!target) return;
  const host = position.host.isConnected && position.host.contains(target) ? position.host : scrollHost(target);
  host.scrollTop = position.top;
  // Align the same card after a grid reflow, or the nearest remaining card after an uninstall.
  host.scrollTop += target.getBoundingClientRect().top - host.getBoundingClientRect().top - position.controlTop;
  target.focus({ preventScroll: true });
}
