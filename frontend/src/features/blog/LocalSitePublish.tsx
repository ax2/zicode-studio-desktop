import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";
import { messageForError } from "./messages";
import { PublicationRecheck } from "./PublicationRecheck";

type Review = {
  confirmationId: string;
  source: string;
  destination: string;
  files: string[];
  totalBytes: number;
};
type Receipt = { destination: string; files: number; verified: boolean; historySaved: boolean };
type Publication = {
  id: number;
  source: string;
  destination: string;
  digest: string;
  files: number;
  startedAt: string;
  completedAt: string | null;
  outcome: "pending" | "verified" | "unverified" | "failed";
  error: string | null;
};

const outcomes: Record<Publication["outcome"], string> = {
  pending: "Publication result not recorded. Check the destination.",
  verified: "Published and verified locally",
  unverified: "Published, but destination verification failed",
  failed: "Publication failed. No files were installed at the destination.",
};

export function LocalSitePublish({
  site,
  buildId,
  disabled,
  dirty,
  invoke,
  run,
}: {
  site: string;
  buildId: string | null;
  disabled: boolean;
  dirty: boolean;
  invoke: Invoke;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [review, setReview] = useState<Review | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [history, setHistory] = useState<{ version: number; entries: Publication[] | null } | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const recent = history?.version === historyVersion ? history.entries : undefined;

  useEffect(() => {
    let cancelled = false;
    void invoke<Publication[]>({ action: "listLocalPublications", site }).then(
      (entries) => {
        if (cancelled) return;
        setHistory({ version: historyVersion, entries });
      },
      () => {
        if (cancelled) return;
        setHistory({ version: historyVersion, entries: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [invoke, site, historyVersion]);

  function prepare(id?: string) {
    void run(async () => {
      setReceipt(null);
      setReview(
        await invoke<Review | null>({
          action: "prepareLocalPublish",
          site,
          ...(id ? { buildId: id } : {}),
        }),
      );
    });
  }
  function finish(confirm: boolean) {
    if (!review) return;
    const confirmationId = review.confirmationId;
    void run(async () => {
      setReview(null);
      if (confirm) {
        try {
          setReceipt(await invoke<Receipt>({ action: "confirmLocalPublish", site, confirmationId }));
        } finally {
          setHistoryVersion((version) => version + 1);
        }
      } else {
        await invoke({ action: "cancelLocalPublish", site, confirmationId });
      }
    });
  }

  return (
    <div className="blog-local-publish">
      {!review && (
        <div className="blog-publish-actions">
          {buildId && (
            <button
              type="button"
              className="ui-button"
              disabled={disabled || dirty}
              onClick={() => prepare(buildId)}
            >
              {t("Publish this build to a folder")}
            </button>
          )}
          <button
            type="button"
            className="ui-button"
            disabled={disabled || dirty}
            onClick={() => prepare()}
          >
            {t("Publish built site to a folder")}
          </button>
        </div>
      )}
      {review && (
        <section aria-label={t("Review local site publication")}>
          <dl>
            <dt>{t("Build output")}</dt>
            <dd>
              <code translate="no">{review.source}</code>
            </dd>
            <dt>{t("New destination folder")}</dt>
            <dd>
              <code translate="no">{review.destination}</code>
            </dd>
          </dl>
          <p>{t("The existing build may be older than the saved articles.")}</p>
          <details>
            <summary>
              {t("Files to publish")} · {review.files.length} ·{" "}
              {Math.ceil(review.totalBytes / 1024)} KiB
            </summary>
            <ul>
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
              {t("Cancel")}
            </button>
            <button
              type="button"
              className="ui-button ui-button--primary"
              disabled={disabled || dirty}
              onClick={() => finish(true)}
            >
              {t("Confirm local publication")}
            </button>
          </div>
        </section>
      )}
      {receipt && (
        <p role="status">
          {t(
            receipt.verified
              ? "Published and verified locally"
              : "Published, but destination verification failed",
          )}
          {" · "}
          {receipt.files} · <code translate="no">{receipt.destination}</code>
          {receipt.historySaved === false && (
            <span> · {t("Could not save the final publication result.")}</span>
          )}
        </p>
      )}
      <details className="blog-publication-history">
        <summary>{t("Recent local publications")}</summary>
        {recent === undefined ? (
          <p>{t("Loading…")}</p>
        ) : recent === null ? (
          <p>{t("Could not read local publication history.")}</p>
        ) : recent.length === 0 ? (
          <p>{t("No local publications recorded.")}</p>
        ) : (
          <ol>
            {recent.map((entry) => {
              const timestamp = entry.completedAt ?? entry.startedAt;
              return (
                <li key={entry.id}>
                  <details>
                    <summary>
                      <time dateTime={timestamp}>{new Date(timestamp).toLocaleString()}</time>
                      {" · "}
                      {t(outcomes[entry.outcome])}
                    </summary>
                    <dl>
                      <dt>{t("Build output")}</dt>
                      <dd><code translate="no">{entry.source}</code></dd>
                      <dt>{t("Destination folder")}</dt>
                      <dd><code translate="no">{entry.destination}</code></dd>
                      <dt>{t("Build SHA-256")}</dt>
                      <dd><code translate="no">{entry.digest}</code></dd>
                      <dt>{t("Files reviewed")}</dt>
                      <dd>{entry.files}</dd>
                    </dl>
                    {entry.error && <p>{t(messageForError(entry.error))}</p>}
                    {(entry.outcome === "verified" || entry.outcome === "unverified") && (
                      <PublicationRecheck
                        publicationId={entry.id}
                        site={site}
                        disabled={disabled}
                        invoke={invoke}
                        run={run}
                      />
                    )}
                  </details>
                </li>
              );
            })}
          </ol>
        )}
      </details>
    </div>
  );
}
