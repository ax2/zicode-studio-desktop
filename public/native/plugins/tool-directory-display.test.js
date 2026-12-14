import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { toolDirectoryDisplay } from "./tool-directory-display.js";

function manifest(path) {
  const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../../tests/fixtures");
  return JSON.parse(readFileSync(join(fixtures, path, "plugin.json"), "utf8"));
}

it("shows a separate ZiDevTools source for a branded capability and an already short title", () => {
  for (const [path, title, application] of [
    ["devtools-windows-file-tools/plugin-manifest-preview-0.1.0-candidate-02", "插件清单预览", "插件清单预览"],
    ["devtools-text-dev57", "JSON 格式化", "文本工具"],
    ["devtools-compare-precise/compare-json-file-0.1.1-candidate-01", "JSON 文件路径查询", "JSON 文件查询与对比"],
  ]) {
    const plugin = manifest(path);
    const capability = plugin.contributes.capabilities[0];
    const tool = Object.freeze({ pluginId: plugin.id, publisher: plugin.publisher, title: capability.title, applicationName: plugin.displayName });
    expect(toolDirectoryDisplay(tool)).toEqual({ title, applicationName: application, sourceLabel: "ZiDevTools", sourceId: plugin.id });
    expect(tool.title).toBe(capability.title);
    expect(tool.applicationName).toBe(plugin.displayName);
  }
});

it("keeps an unconfirmed source and a non-prefix mention unchanged", () => {
  const title = "ZiDevTools: JSON";
  const known = { title, pluginId: "com.zicode.devtools.json-file", publisher: "zicode" };
  expect(toolDirectoryDisplay(known).title).toBe("JSON");
  expect(toolDirectoryDisplay({ ...known, title: "Use ZiDevTools to format" }).title).toBe("Use ZiDevTools to format");
  expect(toolDirectoryDisplay({ ...known, title: "ZiDevTools" }).title).toBe("ZiDevTools");
  for (const other of [{ ...known, publisher: "Other" }, { ...known, pluginId: "com.other.devtools" }, { title }]) {
    expect(toolDirectoryDisplay(other)).toEqual({ title, applicationName: undefined, sourceLabel: undefined, sourceId: other.pluginId });
  }
});
