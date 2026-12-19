export const modelChannelPresets = {
  "openai-studio": { displayName: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai-responses" },
  "deepseek-studio": { displayName: "DeepSeek", baseUrl: "https://api.deepseek.com", api: "openai-completions" },
  "tencent-token-plan-studio": { displayName: "腾讯云 Token Plan", baseUrl: "https://tokenhub.tencentmaas.com/plan/v3", api: "openai-completions" },
  "gemini-studio": { displayName: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", api: "openai-completions" },
  "openrouter-studio": { displayName: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions" },
  "kimi-studio": { displayName: "Kimi", baseUrl: "https://api.moonshot.cn/v1", api: "openai-completions" },
  "zhipu-studio": { displayName: "智谱", baseUrl: "https://open.bigmodel.cn/api/paas/v4", api: "openai-completions" },
} as const;

// Suggestions only. A plan may cover a subset, so never register all of them automatically.
export function manualModelSuggestions(provider: string): readonly string[] | undefined {
  if (provider === "tencent-token-plan-studio") return ["hy3", "deepseek/deepseek-v4-flash", "deepseek/deepseek-v4-pro"];
  if (provider === "zhipu-studio") return ["glm-5.4", "glm-5.3"];
  return undefined;
}

export type ModelChannelPresetId = keyof typeof modelChannelPresets;

export function supportsCatalogFallback(provider: ModelChannelPresetId): boolean {
  return provider === "kimi-studio" || provider === "gemini-studio";
}

export function validManualModelId(id: string): boolean {
  return id.length > 0 && id.length <= 256 && !/[\s\p{Cc}]/u.test(id);
}

export function matchesModelChannelPreset(
  id: ModelChannelPresetId,
  channel: { baseUrl?: unknown; api?: unknown; authHeader?: unknown },
): boolean {
  if (typeof channel.baseUrl !== "string" || channel.authHeader === false) return false;
  if (channel.api !== "openai-completions" && channel.api !== "openai-responses") return false;
  if ((manualModelSuggestions(id) || supportsCatalogFallback(id)) && channel.api !== modelChannelPresets[id].api) return false;
  const url = channel.baseUrl.replace(/\/+$/, "");
  const official = modelChannelPresets[id].baseUrl;
  return url === official || (id === "deepseek-studio" && url === `${official}/v1`);
}
