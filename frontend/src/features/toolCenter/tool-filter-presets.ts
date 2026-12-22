import type { ToolAccessScope } from "../commandPalette/tool-access";
import type { ToolAvailability, ToolPage } from "./manual-tools";

export type DirectoryFilters = { source: string; category: string; availability: ToolAvailability | "" };
export type FilterPreset = DirectoryFilters & { name: string };
type PresetRequest = { kind: "read"; legacy?: FilterPreset[] } |
  { kind: "write"; revision: number; items: FilterPreset[] };
export type PresetSnapshot = { revision: number; items: FilterPreset[] };
export type FilterPresetTransport = (scope: ToolAccessScope, request: PresetRequest) => Promise<PresetSnapshot>;

export function validateSnapshot(value: PresetSnapshot): PresetSnapshot {
  if (!Number.isSafeInteger(value?.revision) || value.revision < 0) throw Error("invalid_presets");
  return { revision: value.revision, items: records(value.items) };
}

export const emptyFilters: DirectoryFilters = { source: "", category: "", availability: "" };
export const presetLimit = 40;
export const nameLimit = 48;

export async function presetKey({ sceneId, workspaceId }: ToolAccessScope) {
  if (!sceneId || !workspaceId) throw Error("missing_scope");
  const bytes = new TextEncoder().encode(JSON.stringify([sceneId, workspaceId]));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `studio.toolFilters.v1.${Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

export function validPresetName(name: string) {
  return name.length > 0 && name.length <= nameLimit && !/[\p{Cc}\\/]/u.test(name) && name === name.trim();
}

function validFilters({ source, category, availability }: DirectoryFilters) {
  return typeof source === "string" && typeof category === "string" &&
    (source === "@external" || source === "@builtin" || /^[a-zA-Z0-9_.-]{0,256}$/.test(source)) &&
    /^[a-zA-Z0-9_.-]{0,64}$/.test(category) &&
    (availability === "" || availability === "available" || availability === "disabled" || availability === "needsPermission") &&
    !!(source || category || availability);
}

export function filterProblem(filters: DirectoryFilters, page: ToolPage) {
  if (!validFilters(filters)) return "empty";
  if (filters.source && !filters.source.startsWith("@") &&
      !page.sources?.some(item => item.pluginId === filters.source)) return "source";
  if (filters.category && !page.categories?.some(item => item.id === filters.category)) return "category";
  return null;
}

// Project every record, including old or externally edited ones, onto the allowlist.
function records(value: unknown): FilterPreset[] {
  if (!Array.isArray(value) || value.length > presetLimit) throw Error("invalid_presets");
  const seen = new Set<string>();
  return value.map(item => {
    const { name, category, source, availability } = item;
    if (typeof name !== "string" || !validPresetName(name) || seen.has(name) ||
        !validFilters({ category, source, availability })) throw Error("invalid_preset");
    seen.add(name);
    return { name, category, source, availability };
  });
}

export function readPresets(key: string): FilterPreset[] {
  const raw = localStorage.getItem(key);
  return raw === null ? [] : records(JSON.parse(raw));
}

export function writePresets(key: string, previous: FilterPreset[], next: FilterPreset[]) {
  const current = readPresets(key);
  if (JSON.stringify(current) !== JSON.stringify(records(previous))) throw Error("presets_changed");
  const saved = records(next);
  if (saved.length) localStorage.setItem(key, JSON.stringify(saved));
  else localStorage.removeItem(key);
  return saved;
}
