import { t } from "../../i18n.js";

const executionCodes = new Set([
  "worker_cancelled", "worker_timeout", "plugin_capability_timeout", "worker_failed", "worker_trapped",
  "worker_protocol_error", "worker_exit_failed", "worker_cleanup_failed", "worker_fuel_exhausted",
  "worker_memory_trap", "worker_stack_exhausted", "permission_denied", "catalog_changed",
  "capability_changed", "result_too_large", "resource_input_invalid", "resource_input_type_unsupported",
]);
const stages = new Set(["preparation", "execution", "cancellation", "statusCheck"]);
const safeId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/.test(value) ? value : "unavailable";

export function toolFailureSummary(tool, { code, stage, elapsedMs, unconfirmed }) {
  const safeCode = executionCodes.has(code) ? code : "unclassified_error";
  const outcome = safeCode === "worker_cancelled" ? "cancelled"
    : safeCode === "worker_timeout" || safeCode === "plugin_capability_timeout" ? "timeout" : "error";
  return {
    schemaVersion: 1,
    pluginId: safeId(tool.pluginId),
    capabilityId: safeId(tool.capabilityId),
    packageVersion: safeId(tool.version),
    stage: stages.has(stage) ? stage : "unavailable",
    elapsedMs: Number.isFinite(elapsedMs) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.round(elapsedMs))) : 0,
    outcome,
    code: safeCode,
    completionUnconfirmed: unconfirmed === true,
  };
}

export function renderToolFailureSummary(container, summary) {
  container.replaceChildren();
  if (!summary) return;
  const details = document.createElement("details");
  const label = document.createElement("summary");
  label.dataset.i18nText = summary.outcome === "timeout" ? "Tool timeout summary"
    : summary.outcome === "cancelled" ? "Tool cancellation summary" : "Tool failure summary";
  label.textContent = t(label.dataset.i18nText);
  const output = document.createElement("textarea");
  output.className = "ui-textarea tool-result";
  output.rows = 5;
  output.readOnly = true;
  output.spellcheck = false;
  output.dataset.i18nAriaLabel = "Redacted tool diagnostics summary";
  output.setAttribute("aria-label", t(output.dataset.i18nAriaLabel));
  const safeText = JSON.stringify(summary, null, 2);
  output.value = safeText;

  const button = document.createElement("button");
  button.type = "button";
  button.className = "ui-button ui-button--secondary";
  button.dataset.i18nText = "Copy diagnostics summary";
  button.textContent = t(button.dataset.i18nText);
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      await navigator.clipboard.writeText(safeText);
      if (output.isConnected) status.textContent = t("Diagnostics summary copied.");
    } catch {
      if (!output.isConnected) return;
      output.focus();
      output.select();
      status.textContent = t("Copy failed. Text selected; use your system copy shortcut.");
    } finally { button.disabled = false; }
  });
  details.append(label, output, button, status);
  container.append(details);
}
