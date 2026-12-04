import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";
import { messageForError } from "./messages";

type Review = {
  id: string;
  engine: string;
  executable: string;
  source: string;
  configName: string;
  files: string[];
};

type Status = {
  id?: string;
  state: "idle" | "running" | "cancelling" | "completed" | "failed" | "cancelled";
  error: string | null;
  diagnostics: string;
  buildId: string | null;
  files: number | null;
};

const messages = {
  idle: "",
  running: "Building an isolated copy of the site…",
  cancelling: "Stopping the site build…",
  completed: "Build ready for local publication",
  failed: "The site build failed",
  cancelled: "The site build was cancelled",
};

export function HugoBuild({
  site,
  dirty,
  disabled,
  invoke,
  run,
  onBuild,
}: {
  site: string;
  dirty: boolean;
  disabled: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>) => Promise<void>;
  onBuild: (id: string | null, active: boolean) => void;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [refreshError, setRefreshError] = useState(false);
  const active = status?.state === "running" || status?.state === "cancelling";
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = await invoke<Status>({ action: "hugoBuildStatus", site });
        if (!stopped) {
          setStatus(next);
          onBuild(next.buildId, next.state === "running" || next.state === "cancelling");
          setRefreshError(false);
          if (next.state === "running" || next.state === "cancelling") {
            timer = setTimeout(refresh, 450);
          }
        }
      } catch {
        if (!stopped) {
          setRefreshError(true);
          if (active) timer = setTimeout(refresh, 1000);
        }
      }
    };
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [active, invoke, onBuild, site]);

  function applyStatus(next: Status) {
    setRefreshError(false);
    setStatus(next);
    onBuild(next.buildId, next.state === "running" || next.state === "cancelling");
  }
  function finish(confirm: boolean) {
    if (!review) return;
    const confirmationId = review.id;
    void run(async () => {
      setReview(null);
      if (confirm)
        applyStatus(await invoke<Status>({ action: "startHugoBuild", site, confirmationId }));
      else await invoke({ action: "discardHugoBuild", site, confirmationId });
    });
  }

  return (
    <section className="blog-local-publish" aria-label={t("Build site locally")}>
      {!review && !active && (
        <button
          type="button"
          className="ui-button"
          disabled={disabled || dirty}
          onClick={() =>
            void run(async () => {
              setReview(await invoke<Review | null>({ action: "prepareHugoBuild", site }));
            })
          }
        >
          {t("Choose Hugo and review build")}
        </button>
      )}
      {review && (
        <>
          <dl>
            <dt>{t("Builder")}</dt>
            <dd>
              <code translate="no">
                {review.engine} · {review.executable}
              </code>
            </dd>
            <dt>{t("Source site")}</dt>
            <dd>
              <code translate="no">
                {review.source} · {review.configName}
              </code>
            </dd>
          </dl>
          <p>
            {t(
              "The build reads a copy of the listed site files and saves the result to Studio’s temporary local storage.",
            )}
          </p>
          <p>{t("Hugo HTTP requests and external commands are disabled.")}</p>
          <details>
            <summary>
              {t("Files to build")} · {review.files.length + 1}
            </summary>
            <ul>
              <li translate="no">{review.configName}</li>
              {review.files.map((file) => (
                <li key={file} translate="no">
                  {file}
                </li>
              ))}
            </ul>
          </details>
          <div className="blog-publish-actions">
            <button
              type="button"
              className="ui-button"
              disabled={disabled}
              onClick={() => finish(false)}
            >
              {t("Cancel build review")}
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={disabled || dirty}
              onClick={() => finish(true)}
            >
              {t("Confirm local build")}
            </button>
          </div>
        </>
      )}
      {status && status.state !== "idle" && (
        <p role="status">
          {t(status.error ? messageForError(status.error) : messages[status.state])}
        </p>
      )}
      {refreshError && <p role="status">{t("Could not refresh the site build status.")}</p>}
      {active && status?.id && (
        <button
          type="button"
          className="ui-button"
          disabled={disabled || status.state === "cancelling"}
          onClick={() =>
            void run(async () => {
              applyStatus(
                await invoke<Status>({
                  action: "cancelHugoBuild",
                  site,
                  confirmationId: status.id,
                }),
              );
            })
          }
        >
          {t("Cancel local build")}
        </button>
      )}
      {status?.diagnostics && (
        <details>
          <summary>{t("Build output log")}</summary>
          <pre className="blog-build-log">{status.diagnostics}</pre>
        </details>
      )}
    </section>
  );
}
