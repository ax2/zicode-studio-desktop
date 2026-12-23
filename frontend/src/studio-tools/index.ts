// Frontend-only Studio SDK for the tool center. Desktop retains grants and execution.
export { t, getLocale, setLocale, translateDocument } from "i18n";
export { MULTI_PROJECT_UI_ENABLED, isWorkspaceEntryVisible } from "../shared/workspaceMode";
export { matchesSearchQuery, matchesSearchTerms, prepareSearchQuery } from "../shared/catalog-search";
export type { PaletteCommand } from "../features/commandPalette/commandPaletteLogic";
export {
  accessCommands, emptyAccess, runWithRecent,
  type ToolAccessMutation, type ToolAccessScope, type ToolAccessStore,
} from "../features/commandPalette/tool-access";
export { useToolAccess } from "../features/commandPalette/use-tool-access";
export { SavedOutputs } from "../features/artifacts/SavedOutputs";
export type { SavedOutput, SavedOutputPage, SavedOutputGateway } from "../features/artifacts/saved-output-types";
export { toolDirectoryDisplay } from "../../../public/native/plugins/tool-directory-display.js";
export {
  createPluginResultActions, type CapturedToolResponse, type ResultActionsGateway, type ResultScope,
} from "../../../public/native/plugins/plugin-result-actions.js";
export { renderToolFailureSummary, toolFailureSummary } from "../../../public/native/plugins/tool-failure-summary.js";
// @ts-expect-error The host owns the plain-JavaScript resource reconciliation panel.
export { createResourceCallRecords } from "../../../public/native/plugins/resource-call-records.js";
