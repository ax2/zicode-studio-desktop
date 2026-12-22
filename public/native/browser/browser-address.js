import { t } from "../studio-browser-sdk.js";

export const searchProviders = [
  ["bing", "Bing", "https://www.bing.com/search", "q"],
  ["baidu", "Baidu", "https://www.baidu.com/s", "wd"],
  ["google", "Google", "https://www.google.com/search", "q"],
  ["duckDuckGo", "DuckDuckGo", "https://duckduckgo.com/", "q"],
];

const queryPlaceholder = "{query}";

export function formatBrowserSearchTemplate(template, query) {
  // Reject literal control characters before normalizing the URL.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are forbidden in search templates.
  if (typeof template !== "string" || !/^https:\/\/[^/?#@]+(?:[/?]|$)/i.test(template) || /[\s#\\\u0000-\u001f\u007f]/.test(template) || new TextEncoder().encode(template).length > 16384) return null;
  const parts = template.split(queryPlaceholder);
  if (parts.length !== 2 || /[{}]|%7[bd]/i.test(parts.join(""))) return null;
  const queryStart = template.indexOf("?");
  if (queryStart < 0 || !/(?:^|&)[^=&]+=[^&]*\{query\}/.test(template.slice(queryStart + 1))) return null;
  try {
    const address = new URL(parts[0] + encodeURIComponent(query) + parts[1]);
    return address.hostname && !address.username && !address.password ? address.href : null;
  } catch { return null; }
}

// Only an explicit submit calls this resolver; typing never contacts a provider.
export function resolveBrowserAddress(raw, engine = "bing", customTemplate = null) {
  const input = raw.trim();
  const invalid = () => { throw new Error(t("Enter a valid web address or search query.")); };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: reject control characters before URL parsing or search submission.
  if (!input || new TextEncoder().encode(input).length > 16384 || /[\u0000-\u001f\u007f]/.test(input)) return invalid();
  if (/^(?:[a-z]:[\\/]|[\\/]|~[\\/])/i.test(input)) return invalid();
  const queryOperator = /^(?:site|filetype|intitle|inurl|before|after):/i.test(input);
  const hostPort = /^(?:localhost|[\w.-]+|\[[\da-f:]+\]):\d+(?:[/?#]|$)/i.test(input);
  const scheme = !queryOperator && !hostPort && /^[a-z][a-z\d+.-]*:/i.test(input);
  const address = !queryOperator && (hostPort || (!/\s/.test(input) && /^(?:localhost(?:[/?#]|$)|\[|[^/?#]+\.[^/?#]+)/i.test(input)));
  if (scheme || address) {
    let url;
    try { url = new URL(scheme ? input : `https://${input}`); } catch { return invalid(); }
    if (url.href === "about:blank") return url.href;
    if (!["https:", "http:"].includes(url.protocol) || !url.hostname || url.username || url.password) return invalid();
    return url.href;
  }
  if (new TextEncoder().encode(input).length > 4096) return invalid();
  const custom = formatBrowserSearchTemplate(customTemplate, input);
  if (custom) return custom;
  const provider = searchProviders.find(([id]) => id === engine);
  if (!provider) return invalid();
  const url = new URL(provider[2]); url.searchParams.set(provider[3], input);
  return url.href;
}
