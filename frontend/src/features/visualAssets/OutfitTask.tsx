import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { SavedAtlasSource } from "./AnimationPanel";
import { GenerationSummary } from "./GenerationFields";
import { imageWorkflowLabel } from "./generation-types";
import { type LibraryRequest, OutfitImagePreview } from "./OutfitImagePicker";
import { type ImageSpecifications, OutputSpecifications } from "./OutputSpecifications";
import { type ImageUsage, OutfitUsage } from "./OutfitUsage";
import { type CreationRequest, type OutfitPlan, outfitError } from "./outfit-types";
import { StyleSummary } from "./StyleFields";

type Job = {
  id: string;
  state: "unknown" | "ready" | "rejected";
  plan: OutfitPlan;
  created: number;
  error?: string | null;
  providerRequestId?: string | null;
  usage?: ImageUsage;
};
type ArchiveReceipt = { assetId: number; jobId?: string; plan?: Pick<OutfitPlan, "libraryId">; sha256?: string };
type Status = { job: Job | null; active: boolean; archived: ArchiveReceipt | null };
type Preview = { base64: string; sha256: string; specifications?: ImageSpecifications | null };
const statusBusyDelays = [250, 500, 1000];
export function OutfitTask({
  id,
  onUseAsAtlas,
  request,
  library,
  libraryId,
  reviewOutput = false,
}: {
  id: string;
  onUseAsAtlas?: (source: SavedAtlasSource) => void;
  request: CreationRequest;
  library: LibraryRequest;
  libraryId: string;
  reviewOutput?: boolean;
}) {
  const [status, setStatus] = useState<Status>();
  const [preview, setPreview] = useState<Preview>();
  const [loadedDigest, setLoadedDigest] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ArchiveReceipt>();
  const saving = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision explicitly re-reads the same job.
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setError("");
    setPreview(undefined);
    setLoadedDigest("");
    async function read(attempt = 0) {
      let next: Status;
      try {
        next = (await request({ kind: "status", id })) as Status;
      } catch (reason) {
        if (!current) return;
        // Retry only the local status read while the generation worker holds the library lock.
        const delay = statusBusyDelays[attempt];
        if (String(reason) === "visual_assets_busy" && delay !== undefined) {
          timer = setTimeout(() => void read(attempt + 1), delay);
        } else {
          setError(t(outfitError(reason)));
        }
        return;
      }
      if (!current) return;
      setStatus(next);
      try {
        if (next.job?.state === "ready" && !next.archived) {
          const inspect = reviewOutput && Boolean(next.job.plan.input.generation);
          const result = (await request({
            kind: "preview",
            id,
            ...(inspect ? { inspect: true } : {}),
          })) as Preview & { mimeType: string };
          if (!current) return;
          if (
            result?.mimeType === "image/png" &&
            typeof result.base64 === "string" &&
            result.base64.length > 0 &&
            result.base64.length <= 700_000 &&
            result.sha256
          ) {
            setPreview(result);
          } else {
            setError(t("Preview unavailable"));
          }
        }
        if (next.active && next.job?.state === "unknown")
          timer = setTimeout(() => void read(), 2500);
      } catch (reason) {
        if (current) setError(t(outfitError(reason)));
      }
    }
    void read();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [request, id, revision, reviewOutput]);
  async function cancel() {
    setBusy(true);
    try {
      await request({ kind: "cancel", id });
      setRevision((value) => value + 1);
    } catch (reason) {
      setError(t(outfitError(reason)));
    } finally {
      setBusy(false);
    }
  }
  async function approve() {
    if (status?.job?.state !== "ready" || !preview || loadedDigest !== preview.sha256 || saving.current)
      return;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      const result = (await request({ kind: "approve", id, sha256: preview.sha256 })) as ArchiveReceipt | null;
      if (!result || !Number.isSafeInteger(result.assetId) || result.assetId <= 0)
        throw new Error("Invalid image approval receipt");
      setSaved(result);
    } catch (reason) {
      // The catalog write may have completed before the approval receipt was lost.
      const current = await request({ kind: "status", id }).catch(() => null) as Status | null;
      const receipt = current?.archived;
      if (receipt?.jobId === id && receipt.plan?.libraryId === libraryId && receipt.sha256 === preview.sha256 &&
        Number.isSafeInteger(receipt.assetId) && receipt.assetId > 0) {
        setSaved(receipt);
      } else {
        setPreview(undefined);
        setLoadedDigest("");
        setError(t(outfitError(reason)));
      }
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const receipt = saved ?? status?.archived;
  const archived = receipt?.assetId;
  const plan = status?.job?.plan;
  const isStyle = plan?.workflow === "style";
  const isGeneration = !!plan?.input.generation;
  const taskTitle = isGeneration
    ? "Image generation task"
    : isStyle
      ? "Style generation task"
      : "Outfit generation task";
  const resultLabel = isGeneration
    ? "Generated image"
    : isStyle
      ? "Restyled image"
      : "Generated outfit";
  const sourceLabel = isStyle || isGeneration ? "Source image" : "Original person";
  // Approved creation archives always refer to the original at revision 1.
  const atlasSource = status?.job?.state === "ready" && isGeneration && typeof archived === "number" &&
    Number.isSafeInteger(archived) && archived > 0 &&
    receipt?.jobId === id && receipt.plan?.libraryId === libraryId
    ? { libraryId, assetId: archived }
    : undefined;
  return (
    <section className="ui-card" aria-label={t(taskTitle)}>
      <h4>{t(taskTitle)}</h4>
      <p className="visual-assets-backup-path">
        {t("Studio request ID")} · <code translate="no">{id}</code>
      </p>
      {status?.job?.providerRequestId && (
        <p className="visual-assets-backup-path">
          {t("Provider request ID")} · <code translate="no">{status.job.providerRequestId}</code>
        </p>
      )}
      <button
        type="button"
        className="ui-button"
        disabled={busy}
        onClick={() => setRevision((value) => value + 1)}
      >
        {t("Refresh generation status")}
      </button>
      {!status && !error && <p role="status">{t("Loading…")}</p>}
      {status && !status.job && (
        <p role="status">
          {t("No saved image task was found. Check settings and review a new plan.")}
        </p>
      )}
      {status?.job?.state === "unknown" && (
        <p role="status">
          {t(
            status.active
              ? isGeneration
                ? "Generating image…"
                : isStyle
                  ? "Restyling image…"
                  : "Generating outfit…"
              : "The generation outcome is unknown. It will not be sent again automatically.",
          )}
        </p>
      )}
      {status?.job?.state === "unknown" && !status.active && status.job.error === "visual_assets_creation_result_format_mismatch" && (
        <p role="status">{t("The provider returned an image in a different format. It was not saved or approved. Check the saved task before trying again; the provider may have charged for the request.")}</p>
      )}
      {status?.job?.state === "rejected" && (
        <p role="status">
          {t(outfitError(status.job.error ?? "visual_assets_creation_provider_rejected"))}
        </p>
      )}
      {status?.active && (
        <>
          <button type="button" className="ui-button" disabled={busy} onClick={() => void cancel()}>
            {t("Cancel generation wait")}
          </button>
          <p>{t("Cancelling the wait does not prove the provider stopped or avoided charges.")}</p>
        </>
      )}
      {plan && (
        <>
          <p className="visual-assets-backup-path">
            {plan.settings.model} · {plan.settings.baseUrl}
          </p>
          <p>{plan.input.description}</p>
          {plan.input.style && <StyleSummary value={plan.input.style} />}
          {plan.input.generation && <GenerationSummary value={plan.input.generation} />}
          <OutfitUsage usage={status?.job?.usage} />
        </>
      )}
      {plan && status?.job?.state === "ready" && (
        <div className="visual-assets-workflows">
          {plan.input.person != null && (
            <figure className="ui-card">
              <figcaption>{t(sourceLabel)}</figcaption>
              <OutfitImagePreview
                request={library}
                libraryId={libraryId}
                assetId={plan.input.person}
                label={t(sourceLabel)}
              />
            </figure>
          )}
          <figure className="ui-card">
            <figcaption>{t(resultLabel)}</figcaption>
            {archived ? (
              <OutfitImagePreview
                request={library}
                libraryId={libraryId}
                assetId={archived}
                label={t(resultLabel)}
              />
            ) : (
              preview && (
                <img
                  key={preview.sha256}
                  alt={t(resultLabel)}
                  src={`data:image/png;base64,${preview.base64}`}
                  onLoad={() => setLoadedDigest(preview.sha256)}
                  onError={() => {
                    setPreview(undefined);
                    setLoadedDigest("");
                    setError(t("Preview unavailable"));
                  }}
                />
              )
            )}
          </figure>
        </div>
      )}
      {reviewOutput && plan?.input.generation && preview && loadedDigest === preview.sha256 && !archived && (
        <OutputSpecifications original={preview.specifications} requested={plan.input.generation.options} />
      )}
      {archived ? (
        <p role="status">
          {t(
            isGeneration
              ? "Generated image saved to the library."
              : isStyle
                ? "Styled image saved to the library. Your original image is unchanged."
                : "Outfit result saved to the library. Your original image is unchanged.",
          )}
        </p>
      ) : (
        status?.job?.state === "ready" && preview && (
          <button
            type="button"
            className="ui-button ui-button--primary"
            disabled={busy || loadedDigest !== preview.sha256}
            onClick={() => void approve()}
          >
            {t(
              isGeneration
                ? "Approve and save generated image"
                : isStyle
                  ? "Approve and save styled image"
                  : "Approve and save outfit result",
            )}
          </button>
        )
      )}
      {atlasSource && onUseAsAtlas && (
        <button type="button" className="ui-button" disabled={busy} onClick={() => onUseAsAtlas(atlasSource)}>
          {t("Use as sprite atlas")}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function OutfitTaskHistory({
  request,
  onOpen,
}: {
  request: CreationRequest;
  onOpen: (id: string) => void;
}) {
  const [page, setPage] = useState<{ entries: Job[]; next: number | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function load(before?: number) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const next = (await request({ kind: "history", before })) as NonNullable<typeof page>;
      setPage({
        entries: before ? [...(page?.entries ?? []), ...next.entries] : next.entries,
        next: next.next,
      });
    } catch (reason) {
      setError(t(outfitError(reason)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ui-card" aria-label={t("Recent image tasks")}>
      <button type="button" className="ui-button" disabled={busy} onClick={() => void load()}>
        {t("Load saved image tasks")}
      </button>
      {page?.entries.map((job) => (
        <p key={job.id}>
          <button
            type="button"
            className="ui-button"
            disabled={busy}
            onClick={() => onOpen(job.id)}
          >
            {t(imageWorkflowLabel(job.plan.workflow))} · {job.plan.input.description} ·{" "}
            {job.plan.settings.model}
          </button>
        </p>
      ))}
      {page && !page.entries.length && <p>{t("No image tasks yet.")}</p>}
      {page?.next != null && (
        <button
          type="button"
          className="ui-button"
          disabled={busy}
          onClick={() => void load(page.next ?? undefined)}
        >
          {t("Load older image tasks")}
        </button>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
