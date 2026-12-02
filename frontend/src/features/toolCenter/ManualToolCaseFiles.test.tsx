import { File as NodeFile } from "node:buffer";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as downloads from "../../shared/download-file";
import { setLocale } from "../../shared/i18n";
import { ManualToolDetail } from "./ManualToolDetail";
import type { ManualTool, ManualToolApi } from "./manual-tools";

const source = " HELLO-world_中\r\n";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function openTool(mode: string, version = "0.1.1") {
  setLocale("en");
  const tool: ManualTool = {
    toolId: mode, accessId: mode, pluginId: "com.zicode.devtools.transforms",
    capabilityId: `devtools.transforms.case.${mode}`, title: mode,
    applicationName: "ZiDevTools Transforms", publisher: "ZiDevTools",
    version, enabled: true, runtime: "wasi",
  };
  const api: ManualToolApi = {
    searchTools: vi.fn(),
    loadTool: vi.fn(async () => ({
      pluginId: tool.pluginId, version: tool.version, revision: "case-revision", enabled: true, permissions: [],
      capability: { id: tool.capabilityId, inputSchema: { type: "object", required: ["text"],
        properties: { text: { type: "string", maxLength: 8192 } }, additionalProperties: false } },
    })),
    invoke: vi.fn(),
  };
  const view = render(<ManualToolDetail tool={tool} revision="case-revision"
    scope={{ sceneId: "programming", workspaceId: "isolated" }} api={api} />);
  return { view, api };
}

it.each([
  ["camel", "helloWorld中"], ["pascal", "HelloWorld中"], ["snake", "hello_world_中"], ["kebab", "hello-world-中"],
])("imports %s source explicitly and downloads the current worker text only on request", async (mode, result) => {
  const download = vi.spyOn(downloads, "downloadFile").mockImplementation(() => {});
  const { view, api } = openTool(mode);
  const form = within(await view.findByRole("form", { name: "Tool inputs" }));
  const file = new NodeFile([source], "identifier.txt");
  const pick = form.getByLabelText("UTF-8 text file");
  vi.mocked(api.invoke).mockResolvedValue({ result: {
    contractVersion: "1.0.0-rc.1", ok: true, data: { text: result }, error: null,
  } });
  await act(async () => { fireEvent.change(pick, { target: { files: [file] } }); });
  expect(api.invoke).not.toHaveBeenCalled();
  expect(download).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(form.getByRole("button", { name: "Execute tool" })); });
  expect(vi.mocked(api.invoke).mock.calls[0][4]).toEqual({ text: source });
  expect(download).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Download processed text" }));
  expect(download).toHaveBeenCalledWith(expect.stringMatching(/^case-\d+\.txt$/), result, "text/plain;charset=utf-8");
  expect(await file.text()).toBe(source);
  fireEvent.change(form.getByRole("textbox", { name: /Source text/ }), { target: { value: "new input" } });
  expect(view.queryByRole("button", { name: "Download processed text" })).toBeNull();
});

it("keeps a valid empty result downloadable after a later successful run and hides failed results", async () => {
  const download = vi.spyOn(downloads, "downloadFile").mockImplementation(() => {});
  const { view, api } = openTool("camel");
  const form = within(await view.findByRole("form", { name: "Tool inputs" }));
  const file = new NodeFile([" \r\n"], "blank.txt");
  const pick = form.getByLabelText("UTF-8 text file");
  const run = form.getByRole("button", { name: "Execute tool" });
  vi.mocked(api.invoke)
    .mockResolvedValueOnce({ result: { contractVersion: "1.0.0-rc.1", ok: false, error: { code: "INVALID_INPUT" } } })
    .mockResolvedValueOnce({ result: { contractVersion: "1.0.0-rc.1", ok: true, data: { text: "" }, error: null } });
  await act(async () => { fireEvent.change(pick, { target: { files: [file] } }); });
  await act(async () => { fireEvent.click(run); });
  expect(view.queryByRole("button", { name: "Download processed text" })).toBeNull();
  await act(async () => { fireEvent.click(run); });
  fireEvent.click(view.getByRole("button", { name: "Download processed text" }));
  expect(download).toHaveBeenCalledWith(expect.stringMatching(/^case-\d+\.txt$/), "", "text/plain;charset=utf-8");
});

it("limits file controls to the reviewed capabilities and plugin version", async () => {
  for (const [operation, version] of [["camel", "0.1.2"], ["upper", "0.1.1"]]) {
    const { view } = openTool(operation, version);
    const form = within(await view.findByRole("form", { name: "Tool inputs" }));
    expect(form.queryByLabelText("UTF-8 text file")).toBeNull();
    view.unmount();
  }
});
