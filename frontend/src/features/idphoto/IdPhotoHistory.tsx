import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";

export interface HistoryScope {
  sceneId: string;
  workspaceId: string;
}

export interface HistoryItem {
  fileName: string;
  modifiedAt: string | null;
}

export interface HistoryPage {
  items: HistoryItem[];
  hasMore: boolean;
}

export interface HistoryPreview {
  fileName: string;
  png: string;
}

export interface IdPhotoHistoryGateway {
  list(offset: number): Promise<HistoryPage>;
  preview(fileName: string): Promise<HistoryPreview>;
  download?(fileName: string): string;
}

const PAGE_SIZE = 100;

export function createBuiltinHistoryGateway(
  scope: HistoryScope,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  location: Location = globalThis.location,
): IdPhotoHistoryGateway {
  async function request<T>(params: Record<string, string>): Promise<T> {
    const query = new URLSearchParams({ sceneId: scope.sceneId, workspaceId: scope.workspaceId, ...params });
    const response = await fetchImpl(new URL("/v2/idphoto/history?" + query, location.origin));
    if (!response.ok) {
      throw new Error(response.status === 403 ? t("ID Photo history access was revoked.") : t("Could not read saved layouts."));
    }
    return await response.json() as T;
  }
  return {
    list: offset => request<HistoryPage>({ offset: String(offset) }),
    preview: fileName => request<HistoryPreview>({ fileName }),
    download: fileName => "/v2/idphoto/file?" + new URLSearchParams({
      workspaceId: scope.workspaceId,
      file: fileName,
    }),
  };
}

export function IdPhotoHistory({ gateway }: { gateway: IdPhotoHistoryGateway }) {
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<HistoryPage | null>(null);
  const [selected, setSelected] = useState("");
  const [preview, setPreview] = useState<HistoryPreview | null>(null);
  const [pageError, setPageError] = useState("");
  const [previewError, setPreviewError] = useState("");
  useEffect(() => {
    let current = true;
    setPage(null);
    setPageError("");
    void gateway.list(offset).then(
      result => { if (current) setPage(result); },
      error => { if (current) setPageError(error?.message || t("Could not read saved layouts.")); },
    );
    return () => { current = false; };
  }, [gateway, offset]);
  useEffect(() => {
    let current = true;
    setPreview(null);
    setPreviewError("");
    if (selected) {
      void gateway.preview(selected).then(
        result => {
          if (!current) return;
          if (result.fileName === selected) setPreview(result);
          else setPreviewError(t("Could not load the layout preview."));
        },
        () => { if (current) setPreviewError(t("Could not load the layout preview.")); },
      );
    }
    return () => { current = false; };
  }, [gateway, selected]);

  function changePage(next: number) {
    setSelected("");
    setOffset(next);
  }
  return (
    <section className="idphoto-history" aria-label={t("Saved layouts")}>
      {pageError ? <p role="alert">{pageError}</p> : null}
      {!page && !pageError ? <p role="status">{t("Loading saved layouts…")}</p> : null}
      {page && page.items.length === 0 ? <p>{t("No saved layouts yet.")}</p> : null}
      {page && page.items.length > 0 ? (
        <div className="idphoto-history-grid">
          <div>
            <ul className="idphoto-history-list">
              {page.items.map(({ fileName, modifiedAt }) => (
                <li key={fileName}>
                  <button type="button" className="ui-button ui-button--secondary" aria-pressed={fileName === selected}
                    onClick={() => setSelected(fileName)}>
                    <span>{fileName}</span>
                    {modifiedAt ? <time dateTime={modifiedAt}>{new Date(modifiedAt).toLocaleString()}</time> : null}
                  </button>
                </li>
              ))}
            </ul>
            {offset > 0 || page.hasMore ? (
              <nav className="idphoto-history-actions" aria-label={t("Saved layouts")}>
                <button type="button" className="ui-button ui-button--secondary" disabled={offset === 0}
                  onClick={() => changePage(Math.max(0, offset - PAGE_SIZE))}>{t("Previous")}</button>
                <button type="button" className="ui-button ui-button--secondary" disabled={!page.hasMore}
                  onClick={() => changePage(offset + PAGE_SIZE)}>{t("Next")}</button>
              </nav>
            ) : null}
          </div>
          <div className="idphoto-history-preview">
            {preview?.fileName === selected ? (
              <>
                <img src={"data:image/png;base64," + preview.png} alt={t("Saved layout preview")} />
                {gateway.download ? <a className="ui-button ui-button--secondary"
                  href={gateway.download(selected)} download={selected}>{t("Download PNG")}</a> : null}
              </>
            ) : selected && !previewError ? <p role="status">{t("Loading layout preview…")}</p> : null}
            {previewError ? <p role="alert">{previewError}</p> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
