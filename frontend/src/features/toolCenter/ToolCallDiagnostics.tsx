import { useEffect, useRef } from "react";
import { renderToolFailureSummary, toolFailureSummary } from "../../../../public/native/plugins/tool-failure-summary.js";
import { t } from "../../shared/i18n";
import type { CallDiagnostics } from "./manual-call-diagnostics";
import type { ManualTool } from "./manual-tools";

export function ToolCallDiagnostics({ trace, tool, phase }: { trace: CallDiagnostics | null; tool: ManualTool; phase: string }) {
  const summaryHost = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target = summaryHost.current;
    if (!target) return;
    const failure = trace?.events.find(event => event.event === "request_failed" || event.event === "cancel_unconfirmed");
    const cancelled = phase === "cancelled" ? trace?.events.find(event => event.code === "worker_cancelled") : undefined;
    const incident = cancelled ?? failure;
    const summary = trace && incident && phase !== "completed"
      ? toolFailureSummary(tool, {
        code: cancelled ? "worker_cancelled" : incident.code,
        stage: cancelled || incident.event === "cancel_unconfirmed" ? "cancellation"
          : trace.events.some(event => event.event === "invoking" && event.at <= incident.at) ? "execution" : "preparation",
        elapsedMs: incident.at - trace.startedAt,
        unconfirmed: phase === "uncertain" || phase === "running" || phase === "cancelling" ||
          (!trace.callId && incident.code === "plugin_capability_timeout"),
      })
      : null;
    renderToolFailureSummary(target, summary);
  }, [trace, tool, phase]);
  if (!trace) return null;
  const metadata = { ...trace, pluginId: tool.pluginId, capabilityId: tool.capabilityId, packageVersion: tool.version, runtime: tool.runtime };
  return <>
    <div ref={summaryHost} className="tool-call-diagnostics" />
    <details className="tool-call-diagnostics">
      <summary>{t("Call troubleshooting details")}</summary>
      <p className="tool-center-source">{t("Only call identifiers, times and status codes are kept here. Inputs, results and raw error messages are excluded. Closing this tool clears this record.")}</p>
      <textarea className="ui-textarea tool-result" readOnly rows={8} aria-label={t("Call troubleshooting record")} value={JSON.stringify(metadata, null, 2)} />
    </details>
  </>;
}
