import strings from "../../public/locales/zh-CN/idphoto.js";

let locale = "en";

export function setLocale(value: string) {
  locale = value.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function getLocale() {
  return locale;
}

export function t(message: string): string {
  if (locale !== "zh-CN") return message;
  if (message === "Previous") return "上一页";
  if (message === "Next") return "下一页";
  return (strings as Record<string, string>)[message] ?? message;
}
