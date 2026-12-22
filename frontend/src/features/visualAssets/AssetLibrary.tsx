import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import { ContactSheet, SheetChoice } from "./ContactSheet";
import { SemanticSearch } from "./SemanticSearch";
import { VisionLabels, type VisionRecord } from "./VisionLabels";
import { PreviewLabels } from "./PreviewLabels";
import { AssetTags } from "./AssetTags";
import type { SavedAtlasSource } from "./AnimationPanel";
import { DuplicateReview } from "./DuplicateReview";
import { BackupPanel } from "./BackupPanel";
import { CharacterPanel } from "./CharacterPanel";
import { CreationSource } from "./CreationSource";
import type { OpenArchivedOutput } from "./ComfyOutputReview";
import { GenerationArchiveDetail, type GenerationArchiveLink } from "./GenerationArchiveDetail";
import {
  AssetCollectionPicker,
  type Collection,
  type CollectionEdit,
  CollectionToolbar,
} from "./Collections";
import { type ImportItem, ImportResults } from "./ImportResults";
import { ReferenceRelink } from "./ReferenceRelink";
import { ReferenceSource, referenceMessage } from "./ReferenceSource";

export type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
export interface Asset {
  id: number;
  name: string;
  digest: string;
  tags?: string[];
  vision?:VisionRecord[];
  previewLabels?: string[];
  collectionIds?: string[];
  referenced?: boolean;
  archivedReference?: boolean;
  generatedFrom?: { attemptId: string; recipeName: string; recipeVersion: number };
  creationJobId?:string;
}
interface Listing {
  duplicateReviewAvailable?: boolean;
  libraryId: string;
  collections?: Collection[];
  page: { assets: Asset[]; next: number | null };
  contactSheetAvailable?: boolean;
  charactersAvailable?: boolean;
  hasCharacters?: boolean;
}

export function AssetLibrary({
  invoke,
  workspaceId,
  sceneId,
  atlasSource,
  isolated,
}: {
  invoke: Invoke;
  workspaceId: string;
  sceneId?: string;
  atlasSource?: SavedAtlasSource;
  isolated?: boolean;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [loadedLibrary, setLoadedLibrary] = useState<{
    workspaceId: string;
    id: string;
    contactSheetAvailable: boolean;
    charactersAvailable: boolean;
  } | null>(null);
  const library = loadedLibrary?.workspaceId === workspaceId ? loadedLibrary : null;
  const [cursors, setCursors] = useState([0]);
  const [refresh, setRefresh] = useState(0);
  const [repair, setRepair] = useState<{ workspace: string; refresh: number; count: number }>();
  const [busy, setBusy] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tag, setTag] = useState("");
  const [collectionId, setCollectionId] = useState("");
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);
  const [importItems, setImportItems] = useState<ImportItem[] | null>(null);
  const [previews, setPreviews] = useState<Record<number, { url: string; message: string }>>({});
  const [openedArchive, setOpenedArchive] = useState<GenerationArchiveLink>();
  const archiveTrigger = useRef<HTMLButtonElement>(null);
  const libraryHeading = useRef<HTMLHeadingElement>(null);
  const openArchived: OpenArchivedOutput = (attemptId, archived, trigger) => {
    if (!library) return;
    archiveTrigger.current = trigger;
    setOpenedArchive({ workspaceId, libraryId: library.id, attemptId, archived });
  };
  const backToHistory = () => {
    const trigger = archiveTrigger.current;
    archiveTrigger.current = null;
    setOpenedArchive(undefined);
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
    else libraryHeading.current?.focus();
  };
  const grid = useRef<HTMLDivElement>(null);
  const editFocus = useRef<{ workspaceId: string; libraryId: string; assetId: number } | null>(null);
  const after = cursors[cursors.length - 1];
  const reloadLibrary = useCallback(() => {
    setCursors([0]);
    setRefresh((value) => value + 1);
  }, []);
  const refreshLibrary = useCallback(() => setRefresh((value) => value + 1), []);

  useLayoutEffect(() => {
    const target = editFocus.current;
    if (!target || busy || backupBusy) return;
    editFocus.current = null;
    const container = grid.current;
    if (!container || target.workspaceId !== workspaceId || target.libraryId !== listing?.libraryId) return;
    if (container.ownerDocument.activeElement === container.ownerDocument.body) {
      container.querySelector<HTMLButtonElement>(`[data-edit-asset-tags="${target.assetId}"]`)?.focus();
    }
  }, [backupBusy, busy, listing, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh explicitly reloads the current page after import or retry.
  useEffect(() => {
    let current = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    setBusy(true);
    setError("");
    setListing(null);
    setPreviews({});
    const request = (value: Record<string, unknown>) =>
      invoke("visual_assets_control", { workspaceId, request: value });
    async function load(attempt = 0) {
      try {
        const result = (await request({
          kind: "list",
          after,
          query: query || undefined,
          ...(tag ? { tag } : {}),
          ...(collectionId ? { collectionId } : {}),
          ...(duplicatesOnly ? { duplicatesOnly: true } : {}),
        })) as Listing;
        if (!current) return;
        if (collectionId && !result.collections?.some((entry) => entry.id === collectionId)) {
          setCollectionId("");
          setCursors([0]);
          return;
        }
        setListing(result);
        setLoadedLibrary({
          workspaceId,
          id: result.libraryId,
          contactSheetAvailable: Boolean(result.contactSheetAvailable),
          charactersAvailable: Boolean(result.charactersAvailable),
        });
        setBusy(false);
        // One preview at a time keeps browser interaction ahead of prefetching.
        for (const asset of result.page.assets) {
          if (!current) return;
          const preview = { url: "", message: "Preview unavailable" };
          try {
            const ticket = (await request({
              kind: "preview",
              libraryId: result.libraryId,
              assetId: asset.id,
              revision: 1,
            })) as { handle: string };
            if (!current) return;
            const data = (await request({ kind: "readPreview", handle: ticket.handle })) as {
              mimeType: string;
              base64: string;
            };
            if (data.mimeType === "image/png" && data.base64.length <= 700_000)
              preview.url = `data:image/png;base64,${data.base64}`;
          } catch (reason) {
            preview.message = referenceMessage(reason, preview.message);
          }
          if (current) setPreviews((previous) => ({ ...previous, [asset.id]: preview }));
        }
      } catch (reason) {
        if (current) {
          // The catalog can be briefly locked by another local read. Only retry
          // this list request; imports and other user actions remain explicit.
          const code = reason instanceof Error ? reason.message : String(reason);
          const delay = [80, 160, 320][attempt];
          if (code === "visual_assets_busy" && delay !== undefined) {
            retryTimer = setTimeout(() => void load(attempt + 1), delay);
            return;
          }
          setError(
            t(
              String(reason).includes("visual_assets_invalid_tags")
                ? "Enter one tag of at most 32 characters."
                : String(reason).includes("visual_assets_busy")
                  ? "The visual library is busy. Wait for the current task to finish, then refresh."
                  : "The visual library could not be loaded. Retry in the local default workspace.",
            ),
          );
          setBusy(false);
        }
      }
    }
    void load();
    return () => {
      current = false;
      clearTimeout(retryTimer);
    };
  }, [invoke, workspaceId, after, query, tag, collectionId, duplicatesOnly, refresh]);

  async function changeCollection(edit: CollectionEdit) {
    if (!listing) return;
    await invoke("visual_assets_control", {
      workspaceId,
      request: { kind: "changeCollections", libraryId: listing.libraryId, edit },
    });
    if (edit.kind === "delete" && edit.id === collectionId) {
      setCollectionId("");
      reloadLibrary();
    } else {
      setRefresh((value) => value + 1);
    }
  }

  async function importImages(kind: "importBatch" | "importReferences") {
    setBusy(true);
    setError("");
    setImportItems(null);
    try {
      const result = (await invoke("visual_assets_control", {
        workspaceId,
        request: { kind },
      })) as { items?: ImportItem[] };
      if (result.items) {
        setImportItems(result.items);
        if (
          result.items.some((item) => item.status === "imported" || item.status === "unconfirmed")
        ) {
          reloadLibrary();
        }
      }
    } catch (reason) {
      const code = String(reason);
      if (code.includes("visual_assets_batch_limit")) {
        setError(t("Select up to 16 images at a time."));
      } else if (code.includes("visual_assets_busy")) {
        setError(
          t("The visual library is busy. Wait for the current task to finish, then refresh."),
        );
      } else {
        setError(
          t(
            referenceMessage(
              reason,
              "Image import failed. Use a static PNG, JPEG or WebP within 24 MiB and 4096 pixels per side.",
            ),
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function reconnectSource(assetId: number) {
    if (!listing) return;
    setBusy(true);
    setError("");
    try {
      const result = (await invoke("visual_assets_control", {
        workspaceId,
        request: {
          kind: "reauthorizeReference",
          libraryId: listing.libraryId,
          assetId,
          revision: 1,
        },
      })) as { updated?: boolean };
      if (result.updated) setRefresh((value) => value + 1);
    } catch (reason) {
      setError(t(referenceMessage(reason, "Could not reconnect the source image.")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="visual-assets-library" aria-label={t("Visual assets")}>
      <header className="visual-assets-library-heading">
        <h3 ref={libraryHeading} tabIndex={-1}>{t("Materials and library")}</h3><div className="ui-toolbar">
        <button
          type="button"
          className="ui-button ui-button--primary"
          disabled={busy || backupBusy || !workspaceId}
          title={t("Select up to 16 images at a time.")}
          onClick={() => void importImages("importBatch")}
        >
          {t("Import images")}
        </button>
        {!isolated && <button
          type="button"
          className="ui-button"
          disabled={busy || backupBusy || !workspaceId}
          title={t("Choose a source folder, then select up to 16 images.")}
          onClick={() => void importImages("importReferences")}
        >
          {t("Reference images")}
        </button>}
        <button
          type="button"
          className="ui-button"
          disabled={busy}
          onClick={() => setRefresh((value) => value + 1)}
        >
          {t("Refresh")}
        </button>
      </div></header>
      {!isolated && <p>{t("Managed originals remain in your local visual library.")}</p>}
      {repair && repair.workspace === workspaceId && repair.refresh === refresh && (
        <p role="status">{t("References updated") + " · " + repair.count}</p>
      )}
      {listing && <ReferenceRelink key={JSON.stringify([workspaceId, listing.libraryId])}
        invoke={invoke} workspaceId={workspaceId} libraryId={listing.libraryId} assets={listing.page.assets}
        disabled={busy || backupBusy} onUpdated={count => { setRepair({ workspace: workspaceId, refresh: refresh + 1, count }); setRefresh(value => value + 1); }} />}
      {openedArchive && (
        <GenerationArchiveDetail
          key={JSON.stringify([openedArchive.workspaceId, openedArchive.libraryId, openedArchive.attemptId, openedArchive.archived.filename, openedArchive.archived.sha256])}
          invoke={invoke}
          target={openedArchive}
          current={openedArchive.workspaceId === workspaceId && openedArchive.libraryId === library?.id}
          onBack={backToHistory}
        />
      )}
      <form
        className="ui-toolbar visual-assets-query"
        aria-label={t("Search image filenames")}
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(searchInput.trim());
          setTag(tagInput.trim());
          reloadLibrary();
        }}
      >
        <input
          type="search"
          className="ui-input"
          aria-label={t("Search image filenames")}
          placeholder={t("Search image filenames")}
          value={searchInput}
          maxLength={64}
          onChange={(event) => setSearchInput(event.target.value)}
        />
        <input
          type="search"
          className="ui-input"
          aria-label={t("Filter by tag")}
          placeholder={t("Filter by tag")}
          value={tagInput}
          maxLength={64}
          onChange={(event) => setTagInput(event.target.value)}
        />
        <button type="submit" className="ui-button" disabled={busy || backupBusy}>
          {t("Search")}
        </button>
        <label>
          <input
            type="checkbox"
            checked={duplicatesOnly}
            disabled={busy || backupBusy}
            onChange={(event) => {
              setDuplicatesOnly(event.target.checked);
              reloadLibrary();
            }}
          />
          {isolated ? t("Matching thumbnails") : t("Exact duplicates")}
        </label>
        <button
          type="button"
          className="ui-button"
          disabled={busy || backupBusy || (!query && !searchInput && !tag && !tagInput)}
          onClick={() => {
            setSearchInput("");
            setQuery("");
            setTagInput("");
            setTag("");
            reloadLibrary();
          }}
        >
          {t("Clear search")}
        </button>
      </form>
      <div className="visual-assets-toolstrip">
        {library && listing?.duplicateReviewAvailable && !backupBusy && (
          <DuplicateReview key={JSON.stringify([workspaceId, library.id, refresh])}
            invoke={invoke} workspaceId={workspaceId} libraryId={library.id} />
        )}
      {!isolated && sceneId && library && (
        <SemanticSearch
          key={JSON.stringify([workspaceId, sceneId, library.id])}
          invoke={invoke}
          sceneId={sceneId}
          workspaceId={workspaceId}
          libraryId={library.id}
        />
      )}
      <details className="visual-assets-tool"><summary>{t("Collections")}{collectionId && " · "+(listing?.collections?.find(c=>c.id===collectionId)?.name??"")}</summary>
      <CollectionToolbar
        collections={listing?.collections ?? []}
        selected={collectionId}
        disabled={busy || backupBusy || !listing}
        onSelect={(id) => {
          setCollectionId(id);
          reloadLibrary();
        }}
        onEdit={changeCollection}
      />
      </details>
      {!isolated && <BackupPanel
        invoke={invoke}
        workspaceId={workspaceId}
        disabled={busy || !workspaceId}
        onBusyChange={setBackupBusy}
        canRestore={
          !query &&
          !tag &&
          !collectionId &&
          !duplicatesOnly &&
          after === 0 &&
          listing?.page.assets.length === 0 &&
          !listing.collections?.length &&
          !listing.hasCharacters
        }
        onRestored={reloadLibrary}
        animation={
          library?.id
            ? {
                libraryId: library.id,
                assets: listing?.page.assets ?? [],
                initialAtlas: atlasSource?.libraryId === library.id
                  ? { id: atlasSource.assetId, name: t("Generated image") }
                  : undefined,
              }
            : undefined
        }
      />}
      {library?.charactersAvailable && (
        <CharacterPanel
          key={JSON.stringify([workspaceId, library.id])}
          invoke={invoke}
          workspaceId={workspaceId}
          sceneId={sceneId}
          libraryId={library.id}
          assets={listing?.page.assets ?? []}
          disabled={busy || backupBusy || !listing}
          onChanged={refreshLibrary}
          onOpenArchived={openArchived}
        />
      )}
      </div>
      {atlasSource && listing && atlasSource.libraryId !== listing.libraryId && (
        <p role="status">{t("The saved image belongs to a different visual library.")}</p>
      )}
      {error && <p role="alert">{error}</p>}
      {importItems && <ImportResults items={importItems} />}
      {busy && <p role="status">{t("Loading...")}</p>}
      {listing?.page.assets.length === 0 && (
        <p>
          {t(
            tag || collectionId || duplicatesOnly
              ? "No assets match these filters."
              : query
                ? "No filenames match this search."
                : "Import an image to start your visual library.",
          )}
        </p>
      )}
      <ContactSheet key={JSON.stringify(["contact-sheet", workspaceId, library?.id])} invoke={invoke} workspaceId={workspaceId}
        libraryId={library?.contactSheetAvailable ? library.id : undefined} disabled={busy || backupBusy || !listing}>
      <div className="visual-assets-grid" ref={grid}>
        {listing?.page.assets.map((asset) => (
          <figure className="ui-card visual-assets-tile" key={asset.id}>
            <div className="visual-assets-tile-image">
            {previews[asset.id]?.url ? (
              <img
                src={previews[asset.id].url}
                alt={asset.name}
                onError={() =>
                  setPreviews((previous) => ({
                    ...previous,
                    [asset.id]: { url: "", message: "Preview unavailable" },
                  }))
                }
              />
            ) : (
              <div className="visual-assets-placeholder">
                {t(previews[asset.id]?.message ?? "Loading...")}
              </div>
            )}
            </div>
            <figcaption title={asset.name}>{asset.name}</figcaption>
            <div className="visual-assets-tile-controls">
            <SheetChoice asset={asset} />
            {asset.referenced && (
              <ReferenceSource
                name={asset.name}
                archived={asset.archivedReference}
                disabled={busy || backupBusy}
                onReconnect={() => void reconnectSource(asset.id)}
              />
            )}
            {asset.generatedFrom && (
              <details className="visual-assets-backup-path">
                <summary>{t("Generation source")}</summary>
                <p>
                  {asset.generatedFrom.recipeName} · {t("Revision")}{" "}
                  {asset.generatedFrom.recipeVersion}
                </p>
                <code>{asset.generatedFrom.attemptId}</code>
              </details>
            )}
            {asset.creationJobId && <CreationSource id={asset.creationJobId} invoke={invoke} workspaceId={workspaceId} sceneId={sceneId} libraryId={listing.libraryId} />}
            {!isolated && sceneId && <VisionLabels key={JSON.stringify([listing.libraryId,asset.id,asset.digest,sceneId,asset.vision?.map(r=>r.id)])} invoke={invoke}
                workspaceId={workspaceId} sceneId={sceneId} libraryId={listing.libraryId} assetId={asset.id} digest={asset.digest}
                preview={previews[asset.id]?.url??""} records={asset.vision??[]} refresh={()=>setRefresh(value=>value+1)} />}
            <PreviewLabels key={listing.libraryId + asset.digest}
              saved={asset.previewLabels ?? []} available={Boolean(previews[asset.id]?.url)} disabled={busy || backupBusy}
              onSave={async labels => {
                await invoke("visual_assets_control", { workspaceId, request: {
                  kind: "setPreviewLabels", libraryId: listing.libraryId, assetId: asset.id,
                  digest: asset.digest, previous: asset.previewLabels ?? [], labels,
                } });
                setRefresh(value => value + 1);
              }}
            />
            <AssetTags
              assetId={asset.id}
              name={asset.name}
              tags={asset.tags ?? []}
              disabled={busy || backupBusy}
              onSave={async (previous, tags) => {
                await invoke("visual_assets_control", {
                  workspaceId,
                  request: {
                    kind: "setTags",
                    libraryId: listing.libraryId,
                    assetId: asset.id,
                    previous,
                    tags,
                  },
                });
              }}
              onSaved={(restoreEditFocus) => {
                if (restoreEditFocus) {
                  editFocus.current = { workspaceId, libraryId: listing.libraryId, assetId: asset.id };
                }
                refreshLibrary();
              }}
              onFilter={(selected) => {
                setTagInput(selected);
                setTag(selected);
                reloadLibrary();
              }}
            />
            <AssetCollectionPicker
              collections={listing.collections ?? []}
              selected={collectionId}
              memberships={asset.collectionIds ?? []}
              name={asset.name}
              assetId={asset.id}
              disabled={busy || backupBusy}
              onEdit={changeCollection}
            />
            </div>
          </figure>
        ))}
      </div>
      </ContactSheet>
      <nav className="ui-toolbar" aria-label={t("Pagination")}>
        <button
          type="button"
          className="ui-button"
          disabled={busy || cursors.length < 2}
          onClick={() => setCursors((values) => values.slice(0, -1))}
        >
          {t("Previous")}
        </button>
        <span>{cursors.length}</span>
        <button
          type="button"
          className="ui-button"
          disabled={busy || listing?.page.next == null}
          onClick={() => {
            const next = listing?.page.next;
            if (next != null) setCursors((values) => [...values, next]);
          }}
        >
          {t("Next")}
        </button>
      </nav>
    </section>
  );
}
