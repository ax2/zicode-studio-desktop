import { FavoriteTransfer } from "./FavoriteTransfer";
import { OpenToolTabs } from "./OpenToolTabs";
import { toolDirectoryDisplay } from "../../../../public/native/plugins/tool-directory-display.js";
import { type DragEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import type { ToolAccessScope, ToolAccessStore } from "../commandPalette/tool-access";
import { useToolAccess } from "../commandPalette/use-tool-access";
import { ManualToolSession } from "./ManualToolSession";
import { ToolFilterPresets } from "./ToolFilterPresets";
import { type DirectoryFilters, emptyFilters } from "./tool-filter-presets";
import { ToolCloseConfirmation } from "./ToolCloseConfirmation";
import type { ResourceTargetProvider, ReceiveNoteDraft } from "./ResourceToolRunner";
import { toolCategoryTitle } from "./tool-categories";
import { captureToolDirectoryPosition, restoreToolDirectoryPosition } from "./tool-directory-position";
import { useDirectoryToolFilter } from "./use-directory-tool-filter";
import { useFileToolFilter, validEntryName } from "./use-file-tool-filter";
import { type ManualTool, type ManualToolApi, type ToolPage, type ToolDirectoryView, type ToolOpenRequest, type ToolFileOffer, type ViewOperation, manualToolError, toolDraftContract } from "./manual-tools";
import { initialTrayToolView, subscribeTrayToolView } from "./tray-tool-view";
import { resolveWorkbenchDraftReceiver, type ReviewWorkbenchDraft, workbenchDraftReceivers } from "./workbench-draft-handoff";
import { findWorkbenchDraft, isWorkbenchDraftTool, snapshotWorkbenchDraft, type KeptWorkbenchDrafts, type WorkbenchDraftReader } from "./workbench-session-draft";

type DraftScope = ToolAccessScope & { api: ManualToolApi };
type OpenedTool = ToolOpenRequest & {
  reloadCount?: number;
  draft?: { scope: DraftScope; values: Record<string, string>; focus?: boolean };
  fileOffer?: ToolFileOffer & { scope: DraftScope; catalogRevision?: number };
};
type PendingFiles = { files: File[]; scope: DraftScope };
type PendingFavoriteMove = {
  scope: DraftScope;
  id: string;
  direction: -1 | 1;
  offset: number;
  revision: number;
  catalogRevision: string;
  trigger: HTMLButtonElement;
};
const INTAKE_MAX_BYTES = 32 * 1024 * 1024;

function fileIntakeFilter(files: File[]): { fileName?: string; selectedFileCount?: number; fileNames?: string[] } {
  const names = files.map(file => file.name);
  if (names.length === 1) return { fileName: names[0] };
  const distinctNames = new Set(names).size === names.length &&
    new TextEncoder().encode(JSON.stringify(names)).length <= 8192;
  return { selectedFileCount: names.length, ...(distinctNames ? { fileNames: names } : {}) };
}

function acceptFileDrag(event: DragEvent<HTMLElement>) {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
}

export function ManualToolDirectory({ api, scope, accessStore, catalogRevision, openApplication, openViewOperation, requestedTool, getResourceTarget, receiveNoteDraft }: {
  api: ManualToolApi; scope: ToolAccessScope; accessStore?: ToolAccessStore;
  catalogRevision?: number;
  openApplication(pluginId: string, capabilityId: string, version: string): (() => void) | undefined;
  openViewOperation?(operation: ViewOperation, revision: string): Promise<unknown> | unknown;
  requestedTool?: ToolOpenRequest;
  getResourceTarget?: ResourceTargetProvider;
  receiveNoteDraft?: ReceiveNoteDraft;
}) {
  const [query, setQuery] = useState("");
  const [composition, setComposition] = useState<string | null>(null);
  const [view, setView] = useState<ToolDirectoryView>(initialTrayToolView);
  const [recentClear, setRecentClear] = useState<{ scope: DraftScope; store: ToolAccessStore; revision: number } | null>(null);
  useEffect(() => subscribeTrayToolView(next => {
    setView(next); setRecentClear(null); setCursor({ offset: 0, revision: null });
  }), []);
  const filterScope = JSON.stringify([scope.sceneId, scope.workspaceId]);
  const [selection, setSelection] = useState({ key: filterScope, filters: emptyFilters });
  const filters = selection.key === filterScope ? selection.filters : emptyFilters;
  const { source, availability, category } = filters;
  function setFilters(next: DirectoryFilters) {
    setSelection({ key: filterScope, filters: next });
    setCursor({ offset: 0, revision: null });
  }
  const [entryRevision, setEntryRevision] = useState(0);
  const fileFilter = useFileToolFilter(api, scope, entryRevision);
  const directoryFilter = useDirectoryToolFilter(api, scope, entryRevision);
  const [cursor, setCursor] = useState<{ offset: number; revision: string | null; accessRevision?: number | null }>({ offset: 0, revision: null });
  const [page, setPage] = useState<ToolPage | null>(null);
  const pageScope = useRef<DraftScope | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<OpenedTool[]>([]);
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const draftScope = useMemo(() => ({ api, sceneId: scope.sceneId, workspaceId: scope.workspaceId }), [api, scope.sceneId, scope.workspaceId]);
  const [pickedFile, setPickedFile] = useState<PendingFiles | null>(null);
  const pendingFile = useRef<PendingFiles | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const [checkingFileTool, setCheckingFileTool] = useState<PendingFiles | null>(null);
  const [fileError, setFileError] = useState("");
  const intake = pickedFile?.scope === draftScope ? pickedFile : null;
  const fileToolsOnly = intake !== null || fileFilter.enabled;
  const directoryToolsOnly = intake === null && directoryFilter.enabled;
  const intakeFilter = useMemo(() => intake ? fileIntakeFilter(intake.files) : null, [intake]);
  const { fileName, selectedFileCount, fileNames } = intakeFilter ?? fileFilter;
  const draftAction = useMemo(() => ({ draftScope, activeTool, catalogRevision }), [draftScope, activeTool, catalogRevision]);
  const currentDraftAction = useRef<typeof draftAction | null>(null);
  const kept = useMemo(() => ({ draftScope, catalogRevision, drafts: new Map() as KeptWorkbenchDrafts }), [draftScope, catalogRevision]);
  const readers = useRef(new Map<string, WorkbenchDraftReader>());
  useLayoutEffect(() => () => kept.drafts.clear(), [kept]);
  const reopen = useCallback((request: ToolOpenRequest): OpenedTool => {
    const saved = findWorkbenchDraft(kept.drafts, request);
    if (!saved) return request;
    kept.drafts.delete(request.tool.capabilityId);
    return { ...request, draft: { scope: kept.draftScope, values: saved.values } };
  }, [kept]);
  const clearPickedFile = useCallback(() => {
    pendingFile.current = null;
    setPickedFile(null);
    setFileError("");
  }, []);
  useLayoutEffect(() => {
    if (pendingFile.current && (activeTool !== null || pendingFile.current.scope !== draftScope)) clearPickedFile();
    for (const item of opened) {
      const offer = item.fileOffer;
      if (offer && (item.tool.toolId !== activeTool || offer.scope !== draftScope || offer.catalogRevision !== catalogRevision)) {
        offer.files = null;
        offer.discard?.();
      }
    }
  }, [opened, activeTool, draftScope, catalogRevision, clearPickedFile]);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  useLayoutEffect(() => {
    currentDraftAction.current = draftAction;
    return () => { currentDraftAction.current = null; };
  }, [draftAction]);
  useEffect(() => {
    setOpened(previous => previous.some(item => item.draft && item.draft.scope !== draftScope)
      ? previous.map(item => item.draft && item.draft.scope !== draftScope
        ? { ...item, draft: undefined, reloadCount: (item.reloadCount ?? 0) + 1 } : item)
      : previous);
  }, [draftScope]);
  function reviewReceivers(source: OpenedTool): ReviewWorkbenchDraft {
    return async (material, isCurrent) => {
      const available = () => isCurrent() && currentDraftAction.current === draftAction &&
        draftAction.activeTool === source.tool.toolId && openedRef.current.includes(source);
      if (!available()) throw new Error("catalog_changed");
      const choices = await Promise.all(workbenchDraftReceivers.map(async choice => {
        const target = await resolveWorkbenchDraftReceiver(api, scope, source, choice.id, material).catch(() => null);
        if (!target || !available()) return null;
        const id = target.tool.toolId;
        const findOpen = () => openedRef.current.find(item => item.tool.toolId === id);
        const readKept = () => kept.drafts.get(target.tool.capabilityId);
        const open = findOpen();
        const saved = readKept();
        const editor = readers.current.get(id)?.();
        if (open && (!editor || editor.contract !== target.contract || open.revision !== target.revision)) return null;
        if (saved && (open || saved.revision !== target.revision || saved.tool.toolId !== id ||
            saved.tool.version !== target.tool.version || saved.contract !== target.contract)) return null;
        const original = editor?.values ?? saved?.values;
        const current = original && snapshotWorkbenchDraft(original);
        // An oversized or unrecognized draft cannot be safely represented in the review.
        if (original && (Object.keys(original).some(field => !Object.hasOwn(target.values, field)) ||
            (Object.values(original).some(Boolean) && !current))) return null;
        return {
          ...choice, current: current ?? null, incoming: target.values,
          async confirm() {
            if (!available()) throw new Error("catalog_changed");
            const fresh = await resolveWorkbenchDraftReceiver(api, scope, source, choice.id, material);
            if (!available() || fresh.contract !== target.contract || fresh.revision !== target.revision ||
                findOpen() !== open || readKept() !== saved) throw new Error("catalog_changed");
            if (open) {
              const live = readers.current.get(id)?.();
              if (!live || live.values !== editor?.values || live.contract !== fresh.contract ||
                  !live.replace(fresh.values)) throw new Error("workbench_receiver_changed");
              focusFromDirectory.current = id;
            } else {
              const existing = openedRef.current;
              if (existing.length >= 8) throw new Error("tool_tabs_full");
              const opened = [...existing, { tool: fresh.tool, revision: fresh.revision,
                draft: { scope: draftScope, values: fresh.values } }];
              openedRef.current = opened;
              setOpened(opened);
              if (saved) kept.drafts.delete(fresh.tool.capabilityId);
            }
            setActiveTool(id);
          },
        };
      }));
      if (!available()) throw new Error("catalog_changed");
      return choices.filter(choice => choice !== null);
    };
  }
  const [runningTools, setRunningTools] = useState<string[]>([]);
  const [closeTarget, setCloseTarget] = useState<{ toolId: string; title: string; trigger: HTMLButtonElement; sceneId: string; workspaceId: string; keepOwner?: typeof kept } | null>(null);
  const runningToolsRef = useRef<string[]>([]);
  const access = useToolAccess(accessStore, scope);
  const [movingFavorite, setMovingFavorite] = useState(false);
  const pendingFavoriteMove = useRef<PendingFavoriteMove | null>(null);
  const historyReady = Boolean(accessStore && !access.loading && !access.error);
  const effectiveView: ToolDirectoryView = historyReady ? view : "all";
  const recentBusy = access.pending || !historyReady || !access.isCurrent;
  const recentConfirmation = effectiveView === "recent" && recentClear?.scope === draftScope &&
    recentClear.store === accessStore && recentClear.revision === access.state.revision;
  const canOrderFavorites = effectiveView === "favorites" && !(fileToolsOnly && (fileName || fileNames));
  const directory = useRef<HTMLDivElement>(null);
  const includeViewOperations = Boolean(openViewOperation) && !fileToolsOnly && !directoryToolsOnly;
  const searchOptions = useMemo(() => ({ query,
    ...(includeViewOperations ? { includeViewOperations: true } : {}),
    ...(fileToolsOnly ? { resourceOnly: true } : {}),
    ...(directoryToolsOnly ? { directoryOnly: true } : {}),
    ...(fileToolsOnly && fileName ? { fileName } : {}),
    ...(fileToolsOnly && selectedFileCount ? { selectedFileCount } : {}),
    ...(fileToolsOnly && fileNames ? { fileNames } : {}),
    ...(source === "@builtin" ? { sourceKind: "builtIn" as const } : source === "@external" ? { sourceKind: "external" as const } : source ? { pluginId: source } : {}),
    ...(availability ? { availability } : {}),
    ...(category ? { categoryId: category } : {}),
    ...(effectiveView !== "all" ? { view: effectiveView, workspaceId: scope.workspaceId } : {}),
  }), [query, includeViewOperations, fileToolsOnly, directoryToolsOnly, fileName, selectedFileCount, fileNames, source,
    availability, category, effectiveView, scope.workspaceId]);
  const searchInput = useRef<HTMLInputElement>(null);
  const returnPosition = useRef<{
    scope: DraftScope;
    searchOptions: typeof searchOptions;
    position: ReturnType<typeof captureToolDirectoryPosition>;
  } | null>(null);
  const loadedPage = useRef<{ cursor: typeof cursor; searchOptions: typeof searchOptions; catalogRevision: typeof catalogRevision } | null>(null);
  const [changedUnavailable, setChangedUnavailable] = useState<DraftScope | null>(null);
  const unavailableFavorites = effectiveView === "favorites" && !fileToolsOnly && !directoryToolsOnly &&
    access.isCurrent && pageScope.current === draftScope && page?.accessRevision === access.state.revision
    ? (page.unavailableFavorites ?? []).filter(entry => access.state.favorites[entry.position - 1] === entry.id) : [];
  const unavailableBusy = loading || recentBusy || movingFavorite || Boolean(error) ||
    loadedPage.current?.searchOptions !== searchOptions || loadedPage.current?.catalogRevision !== catalogRevision;
  const favoriteView = useRef({ scope: draftScope, searchOptions, page, offset: cursor.offset });
  favoriteView.current = { scope: draftScope, searchOptions, page, offset: cursor.offset };
  const switcher = useRef<HTMLFieldSetElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const focusFromDirectory = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (activeTool && focusFromDirectory.current === activeTool) {
      selectedButton.current?.focus({ preventScroll: true });
    }
    focusFromDirectory.current = null;
  }, [activeTool]);
  useLayoutEffect(() => {
    const restore = returnPosition.current;
    if (!restore) return;
    if (restore.scope !== draftScope || restore.searchOptions !== searchOptions) {
      returnPosition.current = null;
      return;
    }
    if (activeTool !== null || loading || !fileFilter.ready || !directoryFilter.ready) return;
    const loaded = loadedPage.current;
    const ready = loaded && loaded.cursor === cursor && loaded.searchOptions === searchOptions && loaded.catalogRevision === catalogRevision;
    if (!ready && !error) return;
    if (ready && page) {
      const offset = Math.min(restore.position.offset, Math.max(0, Math.ceil(page.total / 40) - 1) * 40);
      if (offset !== cursor.offset) {
        setCursor({ offset, revision: page.revision, ...(effectiveView !== "all" ? { accessRevision: page.accessRevision } : {}) });
        return;
      }
    }
    const frame = window.requestAnimationFrame(() => {
      if (returnPosition.current !== restore) return;
      returnPosition.current = null;
      const list = directory.current;
      if (!list?.isConnected || list.querySelector(".manual-tool-directory-list")?.hasAttribute("hidden")) return;
      const focused = list.ownerDocument.activeElement;
      if (focused !== list.ownerDocument.body && focused?.isConnected && !switcher.current?.contains(focused)) return;
      restoreToolDirectoryPosition(list, restore.position, searchInput.current);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeTool, catalogRevision, cursor, directoryFilter.ready, draftScope, effectiveView, error, fileFilter.ready, loading, page, searchOptions]);
  const consumedRequest = useRef<ToolOpenRequest | undefined>(undefined);
  useEffect(() => {
    const refresh = () => setEntryRevision(value => value + 1);
    window.addEventListener("zicode:entry-changed", refresh);
    return () => window.removeEventListener("zicode:entry-changed", refresh);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed filter, workspace or plugin catalog invalidates the cursor.
  useEffect(() => { setCursor({ offset: 0, revision: null }); }, [fileToolsOnly, fileName,
    selectedFileCount, fileNames, directoryToolsOnly, scope.sceneId, scope.workspaceId, catalogRevision]);
  useEffect(() => {
    setCloseTarget(previous => previous && (previous.sceneId !== scope.sceneId || previous.workspaceId !== scope.workspaceId) ? null : previous);
  }, [scope.sceneId, scope.workspaceId]);
  useEffect(() => {
    function revealSelected() {
      const strip = switcher.current, button = selectedButton.current;
      if (!strip || !button || button.dataset.openToolId !== (activeTool ?? "")) return;
      const frame = strip.getBoundingClientRect(), selected = button.parentElement === strip ? button.getBoundingClientRect()
        : button.parentElement?.getBoundingClientRect() ?? button.getBoundingClientRect();
      // Reveal horizontally without scrolling the surrounding form or stealing focus.
      if (selected.left < frame.left) strip.scrollLeft -= frame.left - selected.left;
      else if (selected.right > frame.right) strip.scrollLeft += selected.right - frame.right;
    }
    revealSelected();
    window.addEventListener("resize", revealSelected);
    return () => window.removeEventListener("resize", revealSelected);
  }, [activeTool]);
  useEffect(() => {
    if (!requestedTool || consumedRequest.current === requestedTool) return;
    consumedRequest.current = requestedTool;
    if (!opened.some(item => item.tool.toolId === requestedTool.tool.toolId)) {
      if (opened.length >= 8) { setError("Close an opened tool before opening another."); setActiveTool(null); return; }
      const restored = reopen(requestedTool);
      setOpened(previous => [...previous, restored]);
    }
    setActiveTool(requestedTool.tool.toolId);
  }, [requestedTool, opened, reopen]);
  function closeTool(keepDraft: boolean) {
    if (!closeTarget || runningToolsRef.current.includes(closeTarget.toolId) ||
        closeTarget.sceneId !== scope.sceneId || closeTarget.workspaceId !== scope.workspaceId) return;
    const index = opened.findIndex(item => item.tool.toolId === closeTarget.toolId);
    const entry = opened[index];
    if (!entry) return;
    if (keepDraft) {
      const editor = readers.current.get(closeTarget.toolId)?.();
      const values = editor && snapshotWorkbenchDraft(editor.values);
      if (closeTarget.keepOwner !== kept || !editor || !values || !isWorkbenchDraftTool(entry.tool)) return;
      kept.drafts.set(entry.tool.capabilityId, { tool: entry.tool, revision: entry.revision, values, contract: editor.contract });
    } else if (isWorkbenchDraftTool(entry.tool)) {
      kept.drafts.delete(entry.tool.capabilityId);
    }
    setOpened(previous => previous.filter(item => item.tool.toolId !== closeTarget.toolId));
    if (activeTool === closeTarget.toolId) setActiveTool((opened[index + 1] ?? opened[index - 1])?.tool.toolId ?? null);
    setCloseTarget(null);
  }
  function updateQuery(value: string) {
    if (value === query) return;
    setQuery(value);
    setCursor({ offset: 0, revision: null });
  }
  async function removeUnavailableFavorite(id: string, trigger: HTMLButtonElement) {
    if (unavailableBusy || !page || !unavailableFavorites.some(entry => entry.id === id)) return;
    setChangedUnavailable(null);
    const updated = await access.mutate({ kind: "favoriteRemoveUnavailable", id, revision: access.state.revision,
      catalogRevision: page.revision }, () => {
      setChangedUnavailable(draftScope);
      setCursor({ offset: 0, revision: null });
    });
    if (updated && trigger.ownerDocument.activeElement === trigger) searchInput.current?.focus();
  }
  function changePage(offset: number, revision: string) {
    returnPosition.current = null;
    setCursor({ offset, revision, ...(effectiveView !== "all" ? { accessRevision: page?.accessRevision } : {}) });
    directory.current?.scrollIntoView?.({ block: "start" });
  }
  function pager(position: "top" | "bottom") {
    if (!page || page.total <= 40) return null;
    return <nav className="ui-toolbar" aria-label={`${t("Tool pages")} · ${t(position === "top" ? "Top" : "Bottom")}`}>
      <button type="button" className="ui-button ui-button--secondary" disabled={loading || cursor.offset === 0}
        onClick={() => changePage(Math.max(0, cursor.offset - 40), page.revision)}>{t("Previous")}</button>
      <span>{Math.floor(cursor.offset / 40) + 1} / {Math.max(1, Math.ceil(page.total / 40))}</span>
      <button type="button" className="ui-button ui-button--secondary" disabled={loading || page.nextOffset === null}
        onClick={() => changePage(page.nextOffset ?? 0, page.revision)}>{t("Next")}</button>
    </nav>;
  }
  useEffect(() => {
    const move = pendingFavoriteMove.current;
    if (effectiveView === "favorites" && move?.scope === draftScope && move.revision === access.state.revision) {
      setCursor({ offset: move.offset, revision: move.catalogRevision, accessRevision: move.revision });
    } else if (effectiveView !== "all") {
      pendingFavoriteMove.current = null;
      setCursor({ offset: 0, revision: null });
    }
  }, [effectiveView, access.state.revision, draftScope]);
  useLayoutEffect(() => {
    const move = pendingFavoriteMove.current;
    if (!move || move.scope !== draftScope || effectiveView !== "favorites" || !page || page.accessRevision !== move.revision) return;
    pendingFavoriteMove.current = null;
    const focused = move.trigger.ownerDocument.activeElement;
    if (focused !== move.trigger && focused !== move.trigger.ownerDocument.body) return;
    const button = Array.from(directory.current?.querySelectorAll<HTMLButtonElement>("[data-favorite-move]") ?? [])
      .find(item => item.dataset.favoriteMove === move.id && item.dataset.direction === String(move.direction));
    button?.focus();
  }, [page, draftScope, effectiveView]);
  async function moveFavorite(id: string, index: number, direction: -1 | 1, trigger: HTMLButtonElement) {
    if (!page || movingFavorite || loading || access.loading || access.pending || access.error ||
        page.accessRevision !== access.state.revision || !canOrderFavorites) return;
    const target = cursor.offset + index + direction;
    if (target < 0 || target >= page.total) return;
    const pageOffset = Math.floor(target / 40) * 40;
    const context = favoriteView.current;
    setMovingFavorite(true);
    let move: PendingFavoriteMove | undefined;
    try {
      const neighbor = pageOffset === cursor.offset ? page.items[target - pageOffset] :
        (await api.searchTools(scope.sceneId, { ...searchOptions, offset: pageOffset, revision: page.revision,
          accessRevision: access.state.revision })).items[target - pageOffset];
      const current = favoriteView.current;
      if (current.scope !== context.scope || current.searchOptions !== context.searchOptions ||
          current.page !== context.page || current.offset !== context.offset) return;
      if (!neighbor || neighbor.accessId === id) throw new Error("catalog_changed");
      move = { scope: draftScope, id, direction, offset: pageOffset, revision: access.state.revision + 1,
        catalogRevision: page.revision, trigger };
      pendingFavoriteMove.current = move;
      const result = await access.mutate({ kind: "favoriteSwap", id, neighborId: neighbor.accessId, revision: access.state.revision });
      if (!result && pendingFavoriteMove.current === move) pendingFavoriteMove.current = null;
    } catch (reason) {
      if (pendingFavoriteMove.current === move) pendingFavoriteMove.current = null;
      setError(manualToolError(reason));
    } finally { setMovingFavorite(false); }
  }
  function pickFiles(selection: FileList | null, hasFolder = false, receiver?: ToolOpenRequest) {
    if (!selection?.length && !hasFolder) return;
    const files = Array.from(selection ?? []);
    if (hasFolder || files.length < 1 || files.length > 4 ||
        files.some(file => !validEntryName(file.name) || !Number.isSafeInteger(file.size) || file.size < 0) ||
        files.reduce((total, file) => total + file.size, 0) > INTAKE_MAX_BYTES) {
      setFileError("Choose up to four files totaling at most 32 MiB.");
      return;
    }
    const picked = { files, scope: draftScope };
    pendingFile.current = picked;
    setPickedFile(picked);
    setFileError("");
    if (receiver) {
      void openWithPickedFiles(receiver.tool, receiver.revision, picked, "drop");
      return;
    }
    setPage(null);
    setComposition(null); setQuery(""); setFilters(emptyFilters); setView("all");
  }
  function dropFiles(event: DragEvent<HTMLElement>, receiver?: ToolOpenRequest) {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    const hasFolder = Array.from(event.dataTransfer.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
    pickFiles(event.dataTransfer.files, hasFolder, receiver);
  }

  async function openWithPickedFiles(tool: ManualTool, revision: string, picked: PendingFiles, trigger: HTMLButtonElement | "drop") {
    if (checkingFileTool === picked || pendingFile.current !== picked) return;
    if (openedRef.current.some(item => item.tool.toolId === tool.toolId)) {
      setFileError("Close this tool before opening it with selected files.");
      return;
    }
    if (openedRef.current.length >= 8) {
      setFileError("Close an opened tool before opening another.");
      return;
    }
    setCheckingFileTool(picked);
    setFileError("");
    const current = () => pendingFile.current === picked && currentDraftAction.current === draftAction;
    try {
      const [detail, compatibleTools] = await Promise.all([
        api.loadTool(scope.sceneId, { pluginId: tool.pluginId, capabilityId: tool.capabilityId, revision }),
        trigger === "drop" ? api.searchTools(scope.sceneId, { query: tool.capabilityId, pluginId: tool.pluginId,
          offset: 0, revision, resourceOnly: true, ...fileIntakeFilter(picked.files) }) : null,
      ]);
      if (!current()) return;
      if (compatibleTools && compatibleTools.revision !== revision) {
        throw Object.assign(new Error("Tool context changed"), { code: "catalog_changed" });
      }
      if (compatibleTools && !compatibleTools.items.some(candidate => candidate.toolId === tool.toolId)) {
        setFileError("This tool cannot accept the selected files. Choose another tool.");
        return;
      }
      if (!tool.enabled || tool.runtime !== "wasi" || !detail.enabled || detail.revision !== revision ||
          detail.pluginId !== tool.pluginId || detail.version !== tool.version || detail.capability.id !== tool.capabilityId ||
          detail.resourceInputProfile !== "resource.wasi.input.draft2" ||
          !detail.permissions.some(permission => permission.name === "resource.read" && permission.granted)) {
        setFileError("Tool is unavailable. Check plugin enablement and permissions.");
        return;
      }
      const { resourceInputMin = 1, resourceInputMax = 1 } = detail.capability;
      if (picked.files.length < resourceInputMin || picked.files.length > resourceInputMax) {
        setFileError("This tool cannot accept the selected number of files. Choose another tool.");
        return;
      }
      const existing = openedRef.current;
      if (existing.some(item => item.tool.toolId === tool.toolId) || existing.length >= 8) {
        setFileError("Close an opened tool before opening another.");
        return;
      }
      const restored = reopen({ tool, revision });
      setOpened([...existing, { ...restored, fileOffer: { files: picked.files, scope: draftScope, catalogRevision } }]);
      clearPickedFile();
      if (trigger !== "drop" && trigger.ownerDocument.activeElement === trigger) focusFromDirectory.current = tool.toolId;
      setActiveTool(tool.toolId);
    } catch (reason) {
      if (current()) setFileError(manualToolError(reason));
    } finally {
      setCheckingFileTool(value => value === picked ? null : value);
    }
  }
  useEffect(() => {
    let active = true;
    if (!fileFilter.ready || !directoryFilter.ready) return;
    const controller = new AbortController();
    setLoading(true); setError("");
    const timer = setTimeout(() => {
      void api.searchTools(scope.sceneId, { ...searchOptions, ...cursor }, controller.signal)
        .then(value => {
          if (!active) return;
          pageScope.current = draftScope;
          loadedPage.current = { cursor, searchOptions, catalogRevision };
          setPage(value);
        })
        .catch(reason => {
          if (!active) return;
          loadedPage.current = null;
          setPage(null);
          if (cursor.revision && reason && typeof reason === "object" && "code" in reason && reason.code === "catalog_changed") {
            // A paged snapshot is obsolete. Refresh metadata from page one without closing tools.
            setCursor({ offset: 0, revision: null });
          } else {
            setError(manualToolError(reason));
          }
        })
        .finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [api, scope.sceneId, draftScope, catalogRevision, cursor, searchOptions, fileFilter.ready, directoryFilter.ready]);
  return <div className="manual-tool-directory" ref={directory}>
    <OpenToolTabs opened={opened} active={activeTool} running={runningTools} strip={switcher} selected={selectedButton}
      onSelect={setActiveTool} onClose={(tool, trigger) => setCloseTarget({ toolId: tool.toolId, title: toolDirectoryDisplay(tool).title,
        trigger, sceneId: scope.sceneId, workspaceId: scope.workspaceId,
        keepOwner: snapshotWorkbenchDraft(readers.current.get(tool.toolId)?.()?.values ?? {}) ? kept : undefined })} />
    <div hidden={activeTool !== null} className="manual-tool-directory-list">
    {accessStore && <fieldset className="ui-toolbar" aria-label={t("Tool list")}>
      {(["all", "favorites", "recent"] as const).map(value => <button key={value} type="button"
        className={`ui-button ui-button--${effectiveView === value ? "primary" : "secondary"}`} aria-pressed={effectiveView === value}
        disabled={value !== "all" && !historyReady}
        onClick={() => { setView(value); setRecentClear(null); setCursor({ offset: 0, revision: null }); }}>{t(value === "all" ? "All tools" : value === "favorites" ? "Favorite tools" : "Recently used tools")}</button>)}
      {accessStore && effectiveView === "recent" && !recentConfirmation && <button type="button"
        className="ui-button ui-button--ghost" disabled={recentBusy || !access.state.recent.length}
        onClick={() => setRecentClear({ scope: draftScope, store: accessStore, revision: access.state.revision })}>
        {t("Clear recent tools")}
      </button>}
      {recentConfirmation && <fieldset className="ui-toolbar" aria-label={t("Clear recent tools")}>
        <span className="tool-center-source" role="status">{t("Clear all recent tool records in this workspace?")}</span>
        <button type="button" className="ui-button ui-button--secondary" onClick={() => setRecentClear(null)}>{t("Cancel")}</button>
        <button type="button" className="ui-button ui-button--danger" disabled={recentBusy} onClick={() => {
          setRecentClear(null);
          void access.mutate({ kind: "recentClear", revision: recentClear.revision });
        }}>{t("Confirm clear")}</button>
      </fieldset>}
    </fieldset>}
    {accessStore && view === "favorites" && <FavoriteTransfer key={JSON.stringify([scope.sceneId, scope.workspaceId, catalogRevision])}
      api={api} scope={scope} store={accessStore} disabled={recentBusy || movingFavorite} refresh={access.retry} />}
    <div className="tool-directory-filters">
    <label className="tool-input-field tool-filter-wide">{t("Search individual tools")}
      <input ref={searchInput} type="search" className="ui-input" value={composition ?? query} maxLength={128}
        aria-label={t("Search individual tools")} placeholder={t("Search tools by name, use, alias, or pinyin initials")}
        onCompositionStart={event => setComposition(event.currentTarget.value)}
        onCompositionEnd={event => { setComposition(null); updateQuery(event.currentTarget.value); }}
        onChange={event => {
          const value = event.currentTarget.value;
          if (composition !== null || (event.nativeEvent as InputEvent).isComposing) setComposition(value);
          else updateQuery(value);
        }} />
    </label>
    {page?.sources && <label className="tool-input-field tool-filter-wide">{t("Tool source")}
      <select className="ui-select" aria-label={t("Tool source")} value={source} disabled={loading} onChange={event => {
        setFilters({ ...filters, source: event.target.value });
      }}>
        <option value="">{t("All tool sources")}</option>
        <option value="@builtin">{t("Built-in tools")}</option>
        <option value="@external">{t("External plugin tools")}</option>
        {source && !source.startsWith("@") && !page.sources.some(item => item.pluginId === source) && <option value={source}>{t("Source unavailable in this list")}</option>}
        {page.sources.map(item => {
          const { title, sourceLabel, sourceId } = toolDirectoryDisplay(item);
          return <option key={JSON.stringify([item.pluginId, item.count, item.enabled])} value={item.pluginId}>
            {title}{sourceLabel ? ` · ${sourceLabel}` : ""}{sourceId ? ` · ${sourceId}` : ""} · {item.count}{item.enabled ? "" : ` · ${t("Plugin is disabled")}`}
          </option>;
        })}
      </select>
    </label>}
    <label className="tool-input-field">{t("Tool availability")}
      <select className="ui-select" aria-label={t("Tool availability")} value={availability} disabled={loading} onChange={event => {
        const selected = event.target.value;
        if (selected === "" || selected === "available" || selected === "needsPermission" || selected === "disabled") {
          setFilters({ ...filters, availability: selected });
        }
      }}>
        <option value="">{t("All availability states")}</option>
        <option value="available">{t("Available tools")}</option>
        <option value="needsPermission">{t("Needs plugin permission")}</option>
        <option value="disabled">{t("Plugin is disabled")}</option>
      </select>
    </label>
    {page?.categories && <label className="tool-input-field">{t("Tool category")}
      <select className="ui-select" aria-label={t("Tool category")} value={category} disabled={loading} onChange={event => {
        setFilters({ ...filters, category: event.target.value });
      }}>
        <option value="">{t("All tool categories")}</option>
        {category && !page.categories.some(item => item.id === category) && <option value={category}>{t("Category unavailable in this list")}</option>}
        {page.categories.map(item => <option key={JSON.stringify([item.id, item.count])} value={item.id}>{toolCategoryTitle(item.id)} · {item.count}</option>)}
      </select>
    </label>}
    </div>
    <ToolFilterPresets key={filterScope} scope={scope} transport={accessStore?.filterPresets} current={filters} apply={setFilters}
      page={!loading && !error && fileFilter.ready && directoryFilter.ready && pageScope.current === draftScope &&
        loadedPage.current?.searchOptions === searchOptions && loadedPage.current.catalogRevision === catalogRevision ? page : null} />
    <div className="ui-toolbar tool-resource-filters">
      <input ref={filePicker} type="file" multiple hidden aria-label={t("Choose or drop up to four files")} onChange={event => {
        pickFiles(event.currentTarget.files);
        event.currentTarget.value = "";
      }} />
      <button type="button" className="ui-button ui-button--secondary" onClick={() => filePicker.current?.click()}
        onDragOver={acceptFileDrag} onDrop={event => dropFiles(event)}>{t("Choose or drop up to four files")}</button>
      {intake && <button type="button" className="ui-button ui-button--ghost" onClick={() => {
        clearPickedFile(); setPage(null); setCursor({ offset: 0, revision: null });
      }}>{t(intake.files.length === 1 ? "Clear selected file" : "Clear selected files")}</button>}
      <label>
        <input type="checkbox" checked={fileToolsOnly} disabled={Boolean(intake) || !fileFilter.ready || !directoryFilter.ready}
          onChange={event => { fileFilter.setEnabled(event.target.checked); if (event.target.checked) directoryFilter.setEnabled(false); setCursor({ offset: 0, revision: null }); }} /> {t("Only file resource tools")}
      </label>
      {typeof api.projectDirectories?.choose === "function" && <label>
        <input type="checkbox" checked={directoryToolsOnly} disabled={Boolean(intake) || !fileFilter.ready || !directoryFilter.ready}
          onChange={event => { directoryFilter.setEnabled(event.target.checked); if (event.target.checked) fileFilter.setEnabled(false); setCursor({ offset: 0, revision: null }); }} /> {t("Only folder tools")}
      </label>}
      {(query || source || availability || category || fileFilter.enabled || directoryFilter.enabled || effectiveView !== "all") &&
        <button type="button" className="ui-button ui-button--ghost" disabled={!fileFilter.ready || !directoryFilter.ready}
          onClick={() => { setComposition(null); setQuery(""); setFilters(emptyFilters); setView("all");
            fileFilter.setEnabled(false); directoryFilter.setEnabled(false);
            searchInput.current?.focus();
          }}>{t("Clear filters and show all tools")}</button>}
    </div>
    {fileError && <p role="alert">{t(fileError)}</p>}
    {intake && <p className="tool-center-source" role="status">
      {intake.files.length === 1
        ? t("Selected: {name} · {bytes} bytes").replace("{bytes}", String(intake.files[0].size)).replace("{name}", () => intake.files[0].name)
        : t("Selected files: {names}. Their contents have not been shared.").replace("{names}", () => intake.files.map(file => file.name).join(", "))}
    </p>}
    <p className="tool-center-source">{t("Open a tool or drop files on a file tool to review sharing.")}</p>
    {fileToolsOnly && <p className="tool-center-source">{t("Shows enabled tools with file read permission. File type hints are plugin declarations; check supported formats before sharing.")}</p>}
    {!intake && fileFilter.enabled && fileFilter.fileName && <p role="status" className="tool-center-source">
      {t("Selected file: {name}. Its contents have not been shared.").replace("{name}", () => fileFilter.fileName ?? "")}
    </p>}
    {!intake && fileFilter.enabled && fileFilter.fileNames && <p role="status" className="tool-center-source">
      {t("Selected files: {names}. Their contents have not been shared.").replace("{names}", () => fileFilter.fileNames?.join(", ") ?? "")}
    </p>}
    {!intake && fileFilter.enabled && fileFilter.selectedFileCount && <p className="tool-center-source">{t("Showing tools that declare support for at least {count} input files. Confirm formats and sharing before use.").replace("{count}", String(fileFilter.selectedFileCount))}</p>}
    {fileFilter.failed && <p role="status">{t("The opened file could not be checked. You can select the file tool filter manually.")}</p>}
    {directoryFilter.failed && <p role="status">{t("The opened folder could not be checked. You can select the directory tool filter manually.")}</p>}
    {effectiveView === "recent" && <p className="tool-center-source">{t("This list belongs to the current workspace. Removed tools are hidden.")}</p>}
    {effectiveView === "favorites" && changedUnavailable === draftScope && <p role="status">
      {t("Favorites changed. Review the updated list before removing another tool.")}</p>}
    {unavailableFavorites.length > 0 && <details>
      <summary>{t("Unavailable favorite tools")}</summary>
      <ul>{unavailableFavorites.map(entry => {
        const name = entry.title || t("Favorite at position {position}").replace("{position}", String(entry.position));
        return <li key={entry.id} className="ui-toolbar">
          <span>{name}{!entry.title && <> · <code>{entry.id.slice(-8)}</code></>}</span>
          {entry.source && <span className="tool-center-source">{entry.source}</span>}
          <button type="button" className="ui-button ui-button--secondary" disabled={unavailableBusy}
            aria-label={`${t("Remove favorite")}: ${name}`}
            onClick={event => void removeUnavailableFavorite(entry.id, event.currentTarget)}>{t("Remove favorite")}</button>
        </li>;
      })}</ul>
    </details>}
    {access.error && <p role="alert">{t("Tool history could not be loaded or saved.")}
      <button type="button" className="ui-button ui-button--secondary" onClick={access.retry}>{t("Retry")}</button></p>}
    {(loading || !fileFilter.ready || !directoryFilter.ready) && <p role="status">{t("Loading tools…")}</p>}
    {error && <div role="alert">{t(error)} <button type="button" className="ui-button ui-button--secondary"
      onClick={() => { setCursor({ offset: 0, revision: null }); }}>{t("Reload tools")}</button></div>}
    {page && fileFilter.ready && directoryFilter.ready && <>
      <p role="status" key={page.total}>{t("{count} tools").replace("{count}", String(page.total))}</p>
      {pager("top")}
      <div className="tool-center-grid" aria-busy={loading}>
        {page.items.map((tool, index) => {
          const { title, applicationName, sourceLabel, sourceId } = toolDirectoryDisplay(tool);
          const sourceDescription = `tool-source-${tool.accessId}`;
          const canOrder = canOrderFavorites && access.state.favorites.includes(tool.accessId);
          const orderBusy = loading || movingFavorite || access.pending || page.accessRevision !== access.state.revision;
          const receiver = !loading && tool.kind !== "view-operation" && tool.enabled && tool.runtime === "wasi"
            ? { tool, revision: page.revision } : undefined;
          return <article key={tool.toolId} className="ui-card tool-center-card"
            onDragOver={receiver ? acceptFileDrag : undefined}
            onDrop={receiver ? event => dropFiles(event, receiver) : undefined}>
          <h2>{title}</h2><p className="tool-center-source" id={sourceDescription}>{applicationName} · {tool.publisher} · {tool.version}{sourceLabel && <> · <span className="ui-badge">{sourceLabel}</span></>}{sourceId && <> · <bdi>{sourceId}</bdi></>}</p>
          {tool.description && <p>{tool.description}</p>}
          {tool.kind !== "view-operation" && fileToolsOnly && (fileName || fileNames) && <span className="ui-badge">{t(tool.fileInputMatch === "declared"
            ? fileNames ? "Plugin declares support for every selected filename" : "Plugin declares a matching filename suffix"
            : "Plugin has not declared file types")}</span>}
          {!tool.enabled && <span>{t(tool.availability === "needsPermission" ? "Needs plugin permission" : "Plugin is disabled")}</span>}
          {tool.kind === "view-operation" && <span className="ui-badge">{t("Opens in application")}</span>}
          <div className="ui-toolbar"><button type="button" className="ui-button ui-button--primary" disabled={loading || (tool.kind === "view-operation" && (!openViewOperation || !tool.enabled)) ||
              (intake !== null && (!tool.enabled || tool.runtime !== "wasi"))}
            aria-label={`${t(tool.kind === "view-operation" ? "Open in application" : "Open tool")}: ${title}`}
            aria-describedby={sourceDescription}
            data-directory-tool={tool.accessId}
            aria-disabled={intake !== null && checkingFileTool === intake ? true : undefined}
            onClick={event => {
              if (intake && tool.kind !== "view-operation") {
                void openWithPickedFiles(tool, page.revision, intake, event.currentTarget);
                return;
              }
              if (tool.kind === "view-operation") {
                void Promise.resolve(openViewOperation?.(tool, page.revision)).catch(reason => setError(manualToolError(reason)));
                return;
              }
              if (!opened.some(item => item.tool.toolId === tool.toolId)) {
                if (opened.length >= 8) { setError("Close an opened tool before opening another."); return; }
                const restored = reopen({ tool, revision: page.revision });
                setOpened(previous => [...previous, restored]);
              }
              returnPosition.current = {
                scope: draftScope, searchOptions,
                position: captureToolDirectoryPosition(event.currentTarget, page.items, index, cursor.offset),
              };
              focusFromDirectory.current = tool.toolId;
              setActiveTool(tool.toolId);
            }}>{t(tool.kind === "view-operation" ? "Open in application" : "Open tool")}</button>
            {accessStore && <button type="button" className="ui-button ui-button--ghost"
              disabled={access.loading || access.pending || Boolean(access.error)}
              aria-label={`${t("Favorite")}: ${title}`} aria-pressed={access.state.favorites.includes(tool.accessId)}
              onClick={() => { void access.mutate({ kind: "favoriteSet", id: tool.accessId,
                enabled: !access.state.favorites.includes(tool.accessId) }); }}>
                {/* Shell translation caches text nodes; replace the label when its meaning changes. */}
                <span key={String(access.state.favorites.includes(tool.accessId))}>{t(access.state.favorites.includes(tool.accessId) ? "Remove favorite" : "Favorite")}</span>
              </button>}
            {effectiveView === "recent" && access.state.recent.some(entry => entry.id === tool.accessId) && <button type="button"
              className="ui-icon-button ui-icon-button--sm ui-icon-button--secondary"
              aria-label={`${t("Remove from recent tools")}: ${title}`} aria-describedby={sourceDescription} title={t("Remove from recent tools")}
              disabled={recentBusy || loading || pageScope.current !== draftScope || page.accessRevision !== access.state.revision}
              onClick={() => void access.mutate({ kind: "recentRemove", id: tool.accessId })}><span aria-hidden="true">×</span></button>}
            {canOrder && ([-1, 1] as const).map(direction => {
              const indexInList = cursor.offset + index + direction;
              const blocked = orderBusy || indexInList < 0 || indexInList >= page.total;
              const label = t(direction < 0 ? "Move favorite earlier" : "Move favorite later");
              return <button key={direction} type="button" className="ui-icon-button ui-icon-button--sm ui-icon-button--secondary"
                data-favorite-move={tool.accessId} data-direction={direction} aria-disabled={blocked}
                aria-label={`${label}: ${title}`} title={label} onClick={event => {
                  if (!blocked) void moveFavorite(tool.accessId, index, direction, event.currentTarget);
                }}><span aria-hidden="true">{direction < 0 ? "↑" : "↓"}</span></button>;
            })}
          </div>
        </article>;
        })}
      </div>
      {!loading && page.total === 0 && <p>{t(source || availability || category
        ? "No tools match the selected filters." : "No matching tools")}</p>}
      {pager("bottom")}
    </>}
    </div>
    {opened.map(item => {
      const seededDraft = item.draft?.scope === draftScope ? item.draft : undefined;
      const reloadCount = item.draft && !seededDraft ? (item.reloadCount ?? 0) + 1 : item.reloadCount;
      return <div key={item.tool.toolId} hidden={activeTool !== item.tool.toolId}>
      <ManualToolSession key={JSON.stringify([scope.sceneId, scope.workspaceId, item.tool.toolId, item.revision, reloadCount])}
        onDirectory={() => setActiveTool(null)} api={api} scope={scope} tool={item.tool} revision={item.revision} accessStore={accessStore}
        initialDraft={seededDraft?.values} focusInitialDraft={seededDraft?.focus} onReviewWorkbenchDraft={reviewReceivers(item)}
        workbenchDraftActive={activeTool === item.tool.toolId}
        fileOffer={item.fileOffer}
        draftReaderRef={isWorkbenchDraftTool(item.tool) ? reader => {
          if (reader) readers.current.set(item.tool.toolId, reader); else readers.current.delete(item.tool.toolId);
        } : undefined}
        onReload={async (seed) => {
          if (runningToolsRef.current.includes(item.tool.toolId)) throw Object.assign(new Error("Tool is still running"), { code: "manual_call_busy" });
          const fresh = await api.searchTools(scope.sceneId, { query: item.tool.capabilityId,
            pluginId: item.tool.pluginId, offset: 0, revision: null });
          const replacement = fresh.items.find((candidate): candidate is ManualTool => candidate.kind !== "view-operation" && candidate.toolId === item.tool.toolId &&
            candidate.pluginId === item.tool.pluginId && candidate.capabilityId === item.tool.capabilityId);
          if (!replacement) throw Object.assign(new Error("Tool no longer available"), { code: "capability_unavailable" });
          const detail = await api.loadTool(scope.sceneId, { pluginId: replacement.pluginId,
            capabilityId: replacement.capabilityId, revision: fresh.revision });
          if (currentDraftAction.current?.draftScope !== draftScope || currentDraftAction.current.catalogRevision !== catalogRevision) {
            throw Object.assign(new Error("Tool context changed"), { code: "catalog_changed" });
          }
          if (runningToolsRef.current.includes(item.tool.toolId)) throw Object.assign(new Error("Tool is still running"), { code: "manual_call_busy" });
          const values = seed && seed.contract === toolDraftContract(replacement, detail, fresh.revision)
            ? seed.read() : undefined;
          setOpened(previous => previous.map(entry => entry === item ? {
            tool: replacement,
            revision: fresh.revision,
            reloadCount: (entry.reloadCount ?? 0) + 1,
            ...(values ? { draft: { scope: draftScope, values: { ...values }, focus: false } } : {}),
          } : entry));
        }}
        onRecentChange={access.retry} getResourceTarget={getResourceTarget} receiveNoteDraft={receiveNoteDraft}
        onBusy={busy => {
          runningToolsRef.current = busy ? [...new Set([...runningToolsRef.current, item.tool.toolId])] : runningToolsRef.current.filter(id => id !== item.tool.toolId);
          setRunningTools(runningToolsRef.current);
        }}
        onOpenApplication={openApplication(item.tool.pluginId, item.tool.capabilityId, item.tool.version)} />
      </div>;
    })}
    {closeTarget && closeTarget.sceneId === scope.sceneId && closeTarget.workspaceId === scope.workspaceId && <ToolCloseConfirmation
      title={closeTarget.title} trigger={closeTarget.trigger} busy={runningTools.includes(closeTarget.toolId)} onCancel={() => setCloseTarget(null)}
      restoreFocus={() => (selectedButton.current ?? switcher.current?.querySelector<HTMLButtonElement>("button"))?.focus({ preventScroll: true })}
      onKeepDraft={closeTarget.keepOwner === kept ? () => closeTool(true) : undefined}
      onConfirm={() => closeTool(false)} />}
  </div>;
}
