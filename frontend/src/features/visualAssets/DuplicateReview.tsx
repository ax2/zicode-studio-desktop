import { useEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Asset, Invoke } from "./AssetLibrary";
import { referenceMessage } from "./ReferenceSource";

type Props = { invoke: Invoke; workspaceId: string; libraryId: string };
type Copy = {
  id: number;
  name: string;
  location: string;
  labels: string[];
  problem: string | null;
};
type Report = { groups: Copy[][]; unavailable: Copy[] };

async function scan(
  { invoke, workspaceId, libraryId }: Props,
  signal: AbortSignal,
  progress: (n: number) => void,
) {
  const matches = new Map<string, Copy[]>();
  const unavailable: Copy[] = [];
  async function request(value: Record<string, unknown>) {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const response = await invoke("visual_assets_control", { workspaceId, request: value });
        signal.throwIfAborted();
        return response;
      } catch (error) {
        if (String(error) !== "visual_assets_busy" || attempt >= 5) throw error;
        await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
      }
    }
  }

  let after = 0;
  let count = 0;
  for (;;) {
    const result = (await request({ kind: "list", duplicatesOnly: true, after })) as {
      libraryId: string;
      page: { assets: Asset[]; next: number | null };
    };
    if (result.libraryId !== libraryId) throw Error("library changed");
    for (const item of result.page.assets) {
      const { relative, problem } = (await request({
        kind: "checkDuplicate",
        libraryId,
        assetId: item.id,
        digest: item.digest,
      })) as { relative: string | null; problem: string | null };
      const labels = [
        ...new Set([
          ...(item.tags ?? []),
          ...(item.previewLabels ?? []),
          ...(item.vision?.filter((v) => v.approved).flatMap((v) => v.labels) ?? []),
        ]),
      ];
      const source = item.archivedReference
        ? t("Archived original")
        : item.referenced
          ? t("Linked original")
          : t("Library copy");
      const location = relative ? source + " · " + relative : source;
      const copy = { id: item.id, name: item.name, location, labels, problem };
      if (problem) unavailable.push(copy);
      const group = matches.get(item.digest) ?? [];
      group.push(copy);
      matches.set(item.digest, group);
      progress(++count);
    }
    if (result.page.next === null) break;
    if (!(result.page.next > after)) throw Error("invalid cursor");
    after = result.page.next;
  }
  return { groups: Array.from(matches.values()), unavailable };
}

function Copies({ items, title }: { items: Copy[]; title: string }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(50);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <bdi>{title}</bdi>
      </summary>
      {open && (
        <ul className="asset-copy-list">
          {items.slice(0, limit).map((copy) => (
            <li key={copy.id}>
              <div>
                <strong>
                  <bdi>{copy.name}</bdi>
                </strong>{" "}
                · #{copy.id}
                <div>
                  <bdi>{copy.location}</bdi>
                </div>
                {copy.problem && (
                  <strong>
                    {t(referenceMessage(copy.problem, "The source image could not be opened."))}
                  </strong>
                )}
              </div>
              <div>{copy.labels.length ? copy.labels.join(" · ") : t("No annotations")}</div>
            </li>
          ))}
          {items.length > limit && (
            <li>
              <button type="button" className="ui-button" onClick={() => setLimit(limit + 50)}>
                {t("Show more copies")}
              </button>
            </li>
          )}
        </ul>
      )}
    </details>
  );
}

export function DuplicateReview(props: Props) {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "running" | "cancelled" | "failed">("idle");
  const [count, setCount] = useState(0);
  const [report, setReport] = useState<Report>();
  const [limit, setLimit] = useState(20);
  useEffect(() => () => active.current?.abort(), []);

  function cancel() {
    if (!active.current) return;
    active.current.abort();
    active.current = null;
    setState("cancelled");
  }
  async function start() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState("running");
    setCount(0);
    setLimit(20);
    setReport(undefined);
    try {
      const result = await scan(props, controller.signal, setCount);
      if (controller.signal.aborted) return;
      setReport(result);
      setState("idle");
    } catch {
      if (!controller.signal.aborted) setState("failed");
    } finally {
      if (active.current === controller) active.current = null;
    }
  }

  return (
    <details
      className="visual-assets-tool asset-copy-review"
      onToggle={(e) => {
        if (!e.currentTarget.open) cancel();
      }}
    >
      <summary>{t("Review duplicate images")}</summary>
      <p>
        {t(
          "Groups use original import hashes across the library. Unavailable copies are flagged. No files are changed.",
        )}
      </p>
      <div className="ui-toolbar">
        {state === "running" ? (
          <button type="button" className="ui-button" onClick={cancel}>
            {t("Cancel scan")}
          </button>
        ) : (
          <button type="button" className="ui-button ui-button--primary" onClick={start}>
            {t("Check originals")}
          </button>
        )}
        <span role="status">
          {state === "running" && t("Checked {count} entries").replace("{count}", String(count))}
          {state === "cancelled" && t("Scan cancelled.")}
          {state === "failed" && t("Could not finish checking originals. Retry the scan.")}
          {report &&
            t("{groups} groups · {count} entries · {missing} unavailable")
              .replace("{groups}", String(report.groups.length))
              .replace("{count}", String(count))
              .replace("{missing}", String(report.unavailable.length))}
        </span>
      </div>
      {report && (
        <>
          {report.unavailable.length > 0 && (
            <Copies
              items={report.unavailable}
              title={t("Unavailable originals") + " · " + report.unavailable.length}
            />
          )}
          {report.groups.slice(0, limit).map((group) => (
            <Copies
              key={group[0].id}
              items={group}
              title={
                group[0].name +
                " · " +
                group.length +
                " · " +
                t("{count} annotated").replace(
                  "{count}",
                  String(group.filter((copy) => copy.labels.length).length),
                )
              }
            />
          ))}
          {report.groups.length > limit && (
            <button type="button" className="ui-button" onClick={() => setLimit(limit + 20)}>
              {t("Show more groups")}
            </button>
          )}
        </>
      )}
    </details>
  );
}
