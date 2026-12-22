import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./AssetLibrary";
import type { ArchivedOutput } from "./ComfyOutputReview";

export type GenerationArchiveLink = {
  workspaceId: string;
  libraryId: string;
  attemptId: string;
  archived: ArchivedOutput;
};

const missing = "The archived original version is unavailable. The generation history was kept.";
const changed = "The visual library changed. Open the result from its generation history.";

export function GenerationArchiveDetail({ invoke, target, current, onBack }: {
  invoke: Invoke;
  target: GenerationArchiveLink;
  current: boolean;
  onBack: () => void;
}) {
  const { workspaceId, libraryId, attemptId, archived } = target;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [preview, setPreview] = useState<{ url: string } | { message: string }>();

  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  useEffect(() => {
    if (!current) return;
    let active = true;
    setPreview(undefined);
    const request = (value: Record<string, unknown>) =>
      invoke("visual_assets_control", { workspaceId, request: value });
    async function load() {
      try {
        const result = (await request({
          kind: "openGenerationArchive", libraryId, attemptId, filename: archived.filename,
        })) as { archived: ArchivedOutput; preview: { handle: string } };
        if (!active) return;
        const saved = result.archived;
        if (!archived.sha256 || saved.filename !== archived.filename || saved.assetId !== archived.assetId
          || saved.revision !== archived.revision || saved.sha256 !== archived.sha256) {
          setPreview({ message: changed });
          return;
        }
        const image = (await request({ kind: "readPreview", handle: result.preview.handle })) as {
          mimeType: string;
          base64: string;
        };
        if (!active) return;
        setPreview(image.mimeType === "image/png" && image.base64 && image.base64.length <= 700_000
          ? { url: `data:image/png;base64,${image.base64}` }
          : { message: missing });
      } catch (reason) {
        if (!active) return;
        const code = reason instanceof Error ? reason.message : String(reason);
        setPreview({ message: /visual_assets_(library|window)_changed|visual_assets_default_workspace_required|visual_assets_preview_owner_mismatch/.test(code)
          ? changed : code === "visual_assets_busy"
            ? "The visual library is busy. Wait for the current task to finish, then refresh."
            : missing });
      }
    }
    void load();
    return () => { active = false; };
  }, [archived, attemptId, current, invoke, libraryId, workspaceId]);

  return (
    <section className="ui-panel visual-assets-output-review" aria-labelledby={titleId}>
      <div className="ui-toolbar">
        <h3 ref={heading} id={titleId} tabIndex={-1}>{t("Archived original version")}</h3>
        <button type="button" className="ui-button ui-button--secondary" onClick={onBack}>
          {t("Back to generation history")}
        </button>
      </div>
      <p className="visual-assets-backup-path">{archived.filename}</p>
      {current ? <>
        {!preview && <p role="status">{t("Loading...")}</p>}
        {preview && "message" in preview && <p role="status">{t(preview.message)}</p>}
        {preview && "url" in preview && <>
          <img src={preview.url} alt={archived.filename} onError={() => setPreview({ message: missing })} />
          <p>{t("Asset ID")} · #{archived.assetId} · {t("Revision")} {archived.revision}</p>
          <p className="visual-assets-backup-path">SHA-256 · <code>{archived.sha256}</code></p>
        </>}
      </> : <p role="status">{t(changed)}</p>}
    </section>
  );
}
