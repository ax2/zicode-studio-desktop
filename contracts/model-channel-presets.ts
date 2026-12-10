export const modelChannelPresets = {
  "openai-studio": { displayName: "OpenAI", baseUrl: "https://api.openai.com/v1", api: "openai-responses" },
  "deepseek-studio": { displayName: "DeepSeek", baseUrl: "https://api.deepseek.com", api: "openai-completions" },
  "openrouter-studio": { displayName: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions" },
} as const;

export type ModelChannelPresetId = keyof typeof modelChannelPresets;

export function matchesModelChannelPreset(
  id: ModelChannelPresetId,
  channel: { baseUrl?: unknown; api?: unknown; authHeader?: unknown },
): boolean {
  if (typeof channel.baseUrl !== "string" || channel.authHeader === false) return false;
  if (channel.api !== "openai-completions" && channel.api !== "openai-responses") return false;
  const url = channel.baseUrl.replace(/\/+$/, "");
  const official = modelChannelPresets[id].baseUrl;
  return url === official || (id === "deepseek-studio" && url === `${official}/v1`);
}
