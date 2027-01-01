import assert from "node:assert/strict";
import test from "node:test";
import { composeDictionaries, domains } from "../public/locales/zh-CN/index.js";
import { dictionaryErrors } from "./i18n-dictionary-errors.mjs";

test("identifies both owners of a duplicate and the owner of missing text or changed placeholders", () => {
  assert.deepEqual(dictionaryErrors({
    blog: { Preview: "预览", "Sync {count} articles": "同步 {count} 篇文章" },
    notes: { Preview: "预览", Empty: "", Label: "Label", "Restored {count}": "已恢复 {total}" },
  }), [
    "zh-CN/notes: Preview also appears in zh-CN/blog",
    "zh-CN/notes: Empty needs a translation",
    "zh-CN/notes: Label needs a translation",
    "zh-CN/notes: Restored {count} has different placeholders in its translation",
  ]);
});

test("independent apps can reuse exact translations without mutating the original dictionaries", () => {
  const blog = Object.freeze({ Cancel: "取消", Preview: "预览" });
  const merged = composeDictionaries({ shared: { Cancel: "取消" } }, {
    blog, notes: { Preview: "预览", Cancel: "取消", Sync: "同步" },
  });
  assert.deepEqual(dictionaryErrors(merged.domains), []);
  assert.deepEqual(Object.keys(merged.domains.blog), ["Preview"]);
  assert.deepEqual(Object.keys(merged.domains.notes), ["Sync"]);
  assert.deepEqual({ ...merged.zhCN }, { Cancel: "取消", Preview: "预览", Sync: "同步" });
  assert.equal(blog.Cancel, "取消");
});

test("app conflicts cannot silently replace desktop or peer translations or mask invalid placeholders", () => {
  const merged = composeDictionaries({ shared: { Source: "来源" } }, {
    blog: { Source: "源码", "Total {n}": "总计 {n}" },
    notes: { "Total {n}": "合计 {count}" },
  });
  assert.equal(merged.zhCN.Source, "来源");
  assert.deepEqual(dictionaryErrors(merged.domains), [
    "zh-CN/blog: Source also appears in zh-CN/shared",
    "zh-CN/notes: Total {n} also appears in zh-CN/blog",
    "zh-CN/notes: Total {n} has different placeholders in its translation",
  ]);
});

test("shipped domains have unique keys, translated values, and the same placeholders as the source", () => {
  assert.deepEqual(dictionaryErrors(domains), []);
});
