// The approved 1.0.0 bundle includes the complete dictionary from 7370aad7.
import zhCN from "./zh-CN.v1.js";

let locale = "en";

export function setLocale(value: string) {
  locale = value.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function getLocale() {
  return locale;
}

export function t(message: string): string {
  return locale === "zh-CN" ? ((zhCN as Record<string, string>)[message] ?? message) : message;
}
