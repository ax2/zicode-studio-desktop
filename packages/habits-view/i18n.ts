import zhCN from "../../public/locales/zh-CN/shared.js";

let current = "en";
export function setLocale(locale: string) {
  current = locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}
export function getLocale() {
  return current;
}
export function t(message: string): string {
  return current === "zh-CN" ? ((zhCN as Record<string, string>)[message] ?? message) : message;
}
