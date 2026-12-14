type FailureStage = "preparation" | "execution" | "cancellation" | "statusCheck";
export interface ToolFailureSummary {
  schemaVersion: 1;
  pluginId: string;
  capabilityId: string;
  packageVersion: string;
  stage: FailureStage | "unavailable";
  elapsedMs: number;
  outcome: "timeout" | "cancelled" | "error";
  code: string;
  completionUnconfirmed: boolean;
}
export function toolFailureSummary(tool: { pluginId: string; capabilityId: string; version: string }, details: {
  code?: string; stage: FailureStage; elapsedMs: number; unconfirmed: boolean;
}): ToolFailureSummary;
export function renderToolFailureSummary(container: HTMLElement, summary: ToolFailureSummary | null): void;
