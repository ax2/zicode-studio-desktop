import zhCN from "../../public/locales/zh-CN/shared.js";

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
