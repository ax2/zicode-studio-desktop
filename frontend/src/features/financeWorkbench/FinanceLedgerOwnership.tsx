import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";

type OwnershipStatus = "noLedger" | "unassigned" | "assigned" | "otherWorkspace" | "reviewRequired";
type Kind = "assign" | "revoke";

export type LedgerOwnershipCommand =
  | { action: "status" }
  | { action: "prepare"; kind: Kind }
  | { action: "confirm"; id: string; confirmed: true }
  | { action: "cancel"; id: string };

export interface LedgerOwnershipReply {
  status?: OwnershipStatus;
  reviewId?: string;
  workspace?: string;
}

export type LedgerOwnershipRequest = (scope: string, command: LedgerOwnershipCommand) => Promise<LedgerOwnershipReply>;

const messages: Record<OwnershipStatus, string> = {
  noLedger: "No saved simulation ledger to assign.",
  unassigned: "The legacy simulation ledger has no confirmed workspace.",
  assigned: "This workspace is the confirmed owner.",
  otherWorkspace: "The ledger is assigned to another workspace.",
  reviewRequired: "The ledger has changed since the last confirmation.",
};

function explain(error: unknown) {
  const code = error instanceof Error ? error.message : "";
  if (code === "finance_owner_permission_required") {
    return t("Enable Finance and allow it to read the active Pi session, then refresh.");
  }
  if (code === "finance_owner_changed") return t("The ownership review has expired or changed. Refresh and try again.");
  return t("Could not load or change the ledger ownership.");
}

export function FinanceLedgerOwnership({ scope, request, onChanged }: {
  scope: string;
  request: LedgerOwnershipRequest;
  onChanged?(): void;
}) {
  const [status, setStatus] = useState<OwnershipStatus>();
  const [review, setReview] = useState<{ id: string; workspace: string; kind: Kind }>();
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    let current = true;
    request(scope, { action: "status" }).then(
      ({ status }) => { if (current) setStatus(status); },
      (error) => { if (current) setFailure(explain(error)); },
    ).finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [scope, request]);

  async function run(command: LedgerOwnershipCommand) {
    setBusy(true);
    setFailure("");
    try {
      const reply = await request(scope, command);
      if (command.action === "prepare") {
        if (!reply.reviewId || !reply.workspace) throw new Error("finance_owner_unavailable");
        setReview({ id: reply.reviewId, workspace: reply.workspace, kind: command.kind });
      } else if (command.action === "confirm") {
        onChanged?.();
        setReview(undefined);
        setStatus((await request(scope, { action: "status" })).status);
      } else if (command.action === "cancel") {
        setReview(undefined);
      } else {
        setStatus(reply.status);
      }
    } catch (error) {
      setReview(undefined);
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="finance-ledger-ownership" aria-label={t("Legacy ledger ownership")} aria-busy={busy}>
      <h3>{t("Legacy ledger ownership")}</h3>
      {failure ? <p role="alert">{failure}</p> : status ? <p>{t(messages[status])}</p> : null}
      {review ? (
        <div className="finance-ledger-ownership-review">
          <p>{t("Workspace")} <strong>{review.workspace}</strong></p>
          <p>{t(review.kind === "assign"
            ? "Assign the current saved ledger to this workspace. The original file and existing access stay available."
            : "Clear the workspace assignment so the ledger can be reviewed again. The original file stays available.")}</p>
          <div className="finance-form-actions">
            <button className="ui-button ui-button--ghost ui-button--sm" type="button" disabled={busy}
              onClick={() => void run({ action: "cancel", id: review.id })}>{t("Cancel")}</button>
            <button className="ui-button ui-button--primary ui-button--sm" type="button" disabled={busy}
              onClick={() => void run({ action: "confirm", id: review.id, confirmed: true })}>
              {t(review.kind === "assign" ? "Confirm ownership" : "Confirm clearing ownership")}
            </button>
          </div>
        </div>
      ) : (
        <div className="finance-form-actions">
          <button className="ui-button ui-button--ghost ui-button--sm" type="button" disabled={busy}
            onClick={() => void run({ action: "status" })}>{t("Refresh")}</button>
          {status === "unassigned" || status === "reviewRequired" ? (
            <button className="ui-button ui-button--secondary ui-button--sm" type="button" disabled={busy}
              onClick={() => void run({ action: "prepare", kind: "assign" })}>{t("Review ledger ownership")}</button>
          ) : null}
          {status === "assigned" || status === "reviewRequired" ? (
            <button className="ui-button ui-button--secondary ui-button--sm" type="button" disabled={busy}
              onClick={() => void run({ action: "prepare", kind: "revoke" })}>{t("Clear ownership")}</button>
          ) : null}
        </div>
      )}
    </section>
  );
}
