import { useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";

type Review = {
  confirmationId: string;
  source: string;
  destination: string;
  files: string[];
  totalBytes: number;
};
type Receipt = { destination: string; files: number; verified: boolean };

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
        setReceipt(await invoke<Receipt>({ action: "confirmLocalPublish", site, confirmationId }));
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
        </p>
      )}
    </div>
  );
}
