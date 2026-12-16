import type { ToolAccessScope } from "../commandPalette/tool-access";
import type { WorkbenchDraft } from "./data-workbench-apply";
import { prepareToolInput, toolFields } from "./manual-tool-fields";
import { type ManualTool, type ManualToolApi, type ToolOpenRequest, toolDraftContract } from "./manual-tools";

const compute = "com.zicode.devtools.compute";
const version = "0.2.0";
const prefix = "devtools.compute.table.";
const budget = 8192;

export const workbenchDraftReceivers = [
  { id: "json", title: "Table to JSON" },
  { id: "csv", title: "Table to CSV" },
] as const;

export type WorkbenchDraftReceiver = (typeof workbenchDraftReceivers)[number]["id"];
export type WorkbenchTableMaterial = Pick<WorkbenchDraft, "text" | "format">;
export type WorkbenchDraftReview = {
  id: WorkbenchDraftReceiver;
  title: string;
  current: Record<string, string> | null;
  incoming: Record<string, string>;
  confirm(): Promise<void>;
};

export type ReviewWorkbenchDraft = (
  material: WorkbenchTableMaterial,
  isCurrent: () => boolean,
) => Promise<WorkbenchDraftReview[]>;

export async function resolveWorkbenchDraftReceiver(
  api: ManualToolApi,
  scope: ToolAccessScope,
  source: ToolOpenRequest,
  receiver: WorkbenchDraftReceiver,
  material: WorkbenchTableMaterial,
): Promise<ToolOpenRequest & { values: Record<string, string>; contract: string }> {
  const targetId = prefix + receiver;
  if (
    source.tool.pluginId !== compute ||
    source.tool.version !== version ||
    !source.tool.enabled ||
    source.tool.runtime !== "wasi" ||
    !["json", "csv", "query"].some((mode) => source.tool.capabilityId === prefix + mode) ||
    source.tool.capabilityId === targetId ||
    !workbenchDraftReceivers.some((choice) => choice.id === receiver) ||
    !["json", "csv", "tsv"].includes(material.format) ||
    !material.text.trim() ||
    material.text.length > budget ||
    new TextEncoder().encode(material.text).length > budget
  )
    throw new Error("capability_unavailable");

  const page = await api.searchTools(scope.sceneId, {
    query: targetId,
    pluginId: compute,
    offset: 0,
    revision: null,
  });
  // The locally captured source result can survive a catalog change. Each target is read at the current revision.
  const target = page.items.find(
    (item): item is ManualTool =>
      item.kind !== "view-operation" &&
      item.pluginId === compute &&
      item.capabilityId === targetId &&
      item.runtime === "wasi",
  );
  if (!target || target.version !== version) throw new Error("capability_unavailable");
  if (target.availability === "needsPermission") throw new Error("permission_denied");
  if (!target.enabled) throw new Error("plugin_disabled");

  const detail = await api.loadTool(scope.sceneId, {
    pluginId: compute,
    capabilityId: targetId,
    revision: page.revision,
  });
  if (detail.revision !== page.revision) throw new Error("catalog_changed");
  if (detail.permissions.some(permission => permission.required && !permission.granted)) throw new Error("permission_denied");
  if (!detail.enabled) throw new Error("plugin_disabled");
  const contract = toolDraftContract(target, detail, page.revision);
  const fields = toolFields(detail.capability.inputSchema);
  const values = { text: material.text, options: JSON.stringify({ format: material.format }) };
  const prepared = fields && prepareToolInput(fields, values);
  if (
    !contract ||
    fields?.length !== 2 ||
    !prepared ||
    "error" in prepared ||
    prepared.input.text !== values.text ||
    prepared.input.options !== values.options
  )
    throw new Error("capability_unavailable");
  return { tool: target, revision: page.revision, values, contract };
}
