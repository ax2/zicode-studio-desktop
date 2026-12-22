import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import { isImeComposing } from "@zicode/studio-sdk";
import { OutfitImagePreview } from "./OutfitImagePreview";
import type { Invoke } from "./AssetLibrary";

type Model = { provider: string; model: string; name: string; endpoint: string };
type Hit = { id: number; name: string; matched: string[] };
type RankingInput = { query: string; concepts: string[] };

export function SemanticSearch({
  invoke,
  workspaceId,
  sceneId,
  libraryId,
}: {
  invoke: Invoke;
  workspaceId: string;
  sceneId: string;
  libraryId: string;
}) {
  const [models, setModels] = useState<Model[]>([]);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ concepts: string[]; matches: Hit[] } | null>(null);
  const [pendingRanking, setPendingRanking] = useState<RankingInput | null>(null);

  const [preview, setPreview] = useState<Hit | null>(null);
  const lifecycle = useRef(0);
  useEffect(() => () => { lifecycle.current += 1; }, []);
  const composing = useRef(false);
  const reviewOnRelease = useRef(false);
  const hasSearchInput = selected !== "" && query.trim().length > 0;
  const canReview = !busy && hasSearchInput;
  const request = useCallback(
    (value: Record<string, unknown>) =>
      invoke("visual_assets_control", { workspaceId, request: value }),
    [invoke, workspaceId],
  );
  async function perform(load: boolean) {
    if (busy) return;
    const epoch = lifecycle.current;
    const current = () => lifecycle.current === epoch;
    let ranking = load ? null : pendingRanking;
    setBusy(true);
    setError("");
    try {
      if (load) {
        setSelected("");
        setPreview(null);
        setResult(null);
        setPendingRanking(null);
        const response = (await request({
          kind: "queryModel",
          sceneId,
          action: { kind: "catalog" },
        })) as { models: Model[] };
        if (!current()) return;
        setModels(response.models);
        if (!response.models.length) setError(t("No search models are configured for this scene."));
        return;
      }
      if (!ranking) {
        const model = models[Number(selected)];
        const phrase = query.trim();
        if (!model || !selected || !phrase) return;
        const response = (await request({
          kind: "queryModel",
          sceneId,
          action: { kind: "expand", query: phrase, provider: model.provider, model: model.model },
        })) as { cancelled?: boolean; concepts: string[] };
        if (!current() || response.cancelled) return;
        ranking = { query: phrase, concepts: response.concepts };
      }
      const page = (await request({
        kind: "searchConcepts",
        libraryId,
        ...ranking,
      })) as { matches: Hit[] };
      if (!current()) return;
      setPendingRanking(null);
      setPreview(null);
      setResult({ concepts: ranking.concepts, matches: page.matches });
    } catch (e) {
      if (!current()) return;
      if (ranking) {
        setPendingRanking(ranking);
        setError(t("Local search could not finish. Retry using the terms already returned by the model."));
        return;
      }
      setError(
        t(
          String(e).includes("model_network_permission_required")
            ? "Allow network access for Visual assets in plugin permissions to use a search model."
            : "Model search failed. Check the model settings and try again.",
        ),
      );
    } finally {
      if (current()) setBusy(false);
    }
  }
  function reviewSearch() {
    if (canReview) void perform(false);
  }
  return (
    <details className="visual-assets-tool visual-assets-search-results">
      <summary>{t("Semantic search")}</summary>
      <p>
        {t(
          "Send a search phrase to the selected model, then rank matching filenames and labels on this device.",
        )}
      </p>
      <div className="ui-toolbar">
        <button
          type="button"
          className="ui-button"
          aria-disabled={busy || undefined}
          onClick={() => void perform(true)}
        >
          {t("Load search models")}
        </button>
        {models.length > 0 && (
          <select
            className="ui-input"
            aria-label={t("Search model")}
            value={selected}
            disabled={busy}
            onChange={(e) => {
              setSelected(e.target.value);
              setPendingRanking(null);
              setError("");
              setPreview(null);
              setResult(null);
            }}
          >
            <option value="">{t("Select a model")}</option>
            {models.map((m, i) => (
              <option key={JSON.stringify([m.provider, m.model])} value={String(i)}>
                {m.provider} · {m.name} · {m.endpoint}
              </option>
            ))}
          </select>
        )}
        <input
          className="ui-input"
          aria-label={t("Search phrase")}
          placeholder={t("Search phrase")}
          maxLength={64}
          value={query}
          readOnly={busy}
          onCompositionStart={() => {
            composing.current = true;
            reviewOnRelease.current = false;
          }}
          onCompositionEnd={() => { composing.current = false; }}
          onBlur={() => { reviewOnRelease.current = false; }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.repeat) return;
            const plainEnter = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
            reviewOnRelease.current = canReview && plainEnter && !isImeComposing(event.nativeEvent, composing.current);
            if (reviewOnRelease.current) event.preventDefault();
          }}
          onKeyUp={(event) => {
            if (event.key !== "Enter" || !reviewOnRelease.current) return;
            reviewOnRelease.current = false;
            // Open the native confirmation after release so a held key cannot repeat into it.
            if (!isImeComposing(event.nativeEvent, composing.current)) reviewSearch();
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setPendingRanking(null);
            setError("");
            setPreview(null);
            setResult(null);
          }}
        />
        <button
          type="button"
          className="ui-button"
          disabled={!hasSearchInput}
          aria-disabled={busy || undefined}
          onClick={reviewSearch}
        >
          {t(pendingRanking ? "Retry local search" : "Review model search")}
        </button>
      </div>
      {busy && <p role="status">{t("Loading...")}</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <div>
          <p>{result.concepts.join(" · ")}</p>
          {result.matches.length ? (
            <ol>
              {result.matches.map((hit) => (
                <li key={hit.id}>
                  <button type="button" className="ui-button" onClick={() => setPreview(hit)}>
                    {hit.name}
                  </button>{" "}
                  · {hit.matched.join("、")}
                </li>
              ))}
            </ol>
          ) : (
            <p>{t("No matching assets")}</p>
          )}
        </div>
      )}
      {result && preview && (
        <OutfitImagePreview
          request={request}
          libraryId={libraryId}
          assetId={preview.id}
          label={preview.name}
        />
      )}
    </details>
  );
}
