import { webcrypto } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n.js";
import { createMultiResourceSelection } from "./plugin-multi-resource-selection.js";

const file = (name, text) => ({ name, size: text.length, type: "text/plain",
  arrayBuffer: vi.fn(async () => new TextEncoder().encode(text).buffer) });
function setup({ projectFiles, digestFiles, minResources = 1, maxResources = 4, resourceLabels = [], maxBytes } = {}) {
  setLocale("en"); vi.stubGlobal("crypto", webcrypto);
  document.body.innerHTML = "<main></main>";
  const first = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const second = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const lengths = new Map(); let issued = 0;
  const gateway = { prepareResource: vi.fn(async request => {
    const id = [first, second][issued++]; lengths.set(id, request.byteLength); return { resourceId: id };
  }), appendResource: vi.fn(async (_access, offset, base64) => ({ uploadedBytes: offset + atob(base64).length })),
  commitResource: vi.fn(async access => ({ ...access, confirmed: true, byteLength: lengths.get(access.resourceId) })),
  revokeResource: vi.fn(async () => ({})), digestFiles, ...(projectFiles ? { projectFiles } : {}) };
  const onResource = vi.fn();
  const controller = createMultiResourceSelection({ container: document.querySelector("main"),
    plugin: { id: "provider", capabilities: [{ id: "archive.create" }] },
    target: { instanceId: "r", sessionId: "s", workspaceId: "workspace" }, gateway, catalogRevision: "a".repeat(64),
    isCurrent: () => true, onResource, maxResources, minResources, resourceLabels, maxBytes, allowOriginalFile: Boolean(digestFiles) });
  const input = document.querySelector('input[type="file"]');
  const button = label => [...document.querySelectorAll("button")].find(item => item.textContent === label);
  const choose = files => { Object.defineProperty(input, "files", { configurable: true, value: files }); input.dispatchEvent(new Event("change")); };
  return { controller, gateway, onResource, input, button, choose };
}
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; setLocale("zh-CN"); });

it("uses one native selection, confirms the two files in order and preserves them if the picker is cancelled", async () => {
  const owner = { runtimeId: "r", sessionId: "s", pluginId: "provider", capabilityId: "archive.create" };
  const one = { grantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", name: "外部.txt", byteLength: 3 };
  const two = { grantId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: "other.txt", byteLength: 1 };
  const digestFiles = { choose: vi.fn(async () => ({ schemaVersion: 1, profile: "resource.local-file.native-selection.draft1",
    owner, contentRead: false, confirmed: false, expiresInSeconds: 120, files: [one, two] })),
    cancel: vi.fn(async () => {}), commit: vi.fn(async (_workspace, _owner, id) => {
      const file = id === one.grantId ? one : two;
      const access = { owner, resourceId: id, contentVersion: "c".repeat(64) };
      return { profile: "resource.local-file.draft1", confirmed: true, byteLength: file.byteLength,
        originalFile: { name: file.name, byteLength: file.byteLength }, access, ...access };
    }) };
  const view = setup({ digestFiles });
  expect(view.input.hidden).toBe(true);
  view.button("Browse local files").click();
  await vi.waitFor(() => expect(view.button("Confirm file sharing").disabled).toBe(false));
  expect(document.querySelector("li").textContent).toContain(one.name);
  expect(digestFiles.commit).not.toHaveBeenCalled();
  expect(view.onResource).not.toHaveBeenCalled();
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledOnce());
  expect(digestFiles.commit.mock.calls.map(call => call[2])).toEqual([one.grantId, two.grantId]);
  expect(view.controller.getOriginalFiles().map(file => file.fileName)).toEqual([one.name, two.name]);
  digestFiles.choose.mockResolvedValue(null);
  view.button("Browse local files").click();
  await vi.waitFor(() => expect(view.button("Browse local files").disabled).toBe(false));
  expect(view.gateway.revokeResource).not.toHaveBeenCalled();
  expect(view.controller.getOriginalFiles()).toHaveLength(2);
  view.button("Cancel file sharing").click();
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(2);
  view.controller.destroy();
});

it("requires the declared minimum before sharing and shows ordered input roles", async () => {
  const view = setup({ minResources: 2, maxResources: 2, resourceLabels: ["Input text", "Replacement template"] });
  const first = file("source.txt", "one"), second = file("replacement.txt", "two");
  view.choose([first]);
  expect(view.button("Confirm file sharing").disabled).toBe(true);
  expect(document.body.textContent).toContain("at least 2 files");
  expect(first.arrayBuffer).not.toHaveBeenCalled();
  view.choose([first, second]);
  expect(document.querySelector("li").textContent).toContain("Input text: source.txt");
  expect(view.button("Confirm file sharing").disabled).toBe(false);
  document.querySelector('[aria-label="Move input down"]').click();
  expect(document.querySelector("li").textContent).toContain("Input text: replacement.txt");
  expect(view.gateway.prepareResource).not.toHaveBeenCalled();
  setLocale("zh-CN");
  expect(document.querySelector("li").textContent).toContain("输入文本: replacement.txt");
  setLocale("en");
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledWith(expect.objectContaining({ additionalResources: expect.any(Array) })));
  expect(atob(view.gateway.appendResource.mock.calls[0][2])).toBe("two");
  document.querySelector('[aria-label="Move input up"]:not([disabled])').click();
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(2);
  expect(view.onResource).toHaveBeenLastCalledWith(null);
  expect(document.body.textContent).toContain("Confirm sharing again");
  view.controller.destroy();
});

it("reordering cannot enable an oversize selection", () => {
  const view = setup({ minResources: 2, maxResources: 2, resourceLabels: ["Input text", "Replacement template"] });
  const large = { ...file("oversize.txt", "x"), size: 33 * 1024 * 1024 };
  view.choose([large, file("other.txt", "x")]);
  document.querySelector('[aria-label="Move input down"]').click();
  expect(view.button("Confirm file sharing").disabled).toBe(true);
  expect(view.gateway.prepareResource).not.toHaveBeenCalled();
  view.controller.destroy();
});

it("checks the scoped per-file limit and shares ordered browser JSON selections as raw snapshots", async () => {
  const limit = 1024 * 1024;
  const view = setup({ minResources: 2, maxResources: 2, maxBytes: limit,
    resourceLabels: ["Left JSON file", "Right JSON file"] });
  const left = { ...file("left.json", "[]"), type: "application/json" };
  const right = { ...file("right.json", "{}"), type: "application/json" };
  view.choose([left, { ...right, size: limit + 1 }]);
  expect(view.button("Confirm file sharing").disabled).toBe(true);
  expect(document.body.textContent).toContain("Each file must be at most 1 MiB.");
  expect(right.arrayBuffer).not.toHaveBeenCalled();
  view.choose([left, right]);
  expect([...document.querySelectorAll("li")].map(item => item.textContent)).toEqual([
    expect.stringContaining("Left JSON file: left.json"), expect.stringContaining("Right JSON file: right.json"),
  ]);
  expect(view.gateway.prepareResource).not.toHaveBeenCalled();
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledOnce());
  expect(view.gateway.prepareResource.mock.calls.map(([request]) => request.mimeType)).toEqual([
    "application/octet-stream", "application/octet-stream",
  ]);
  expect(view.gateway.appendResource.mock.calls.map(call => atob(call[2]))).toEqual(["[]", "{}"]);
  view.controller.destroy();
});

it("keeps the browser file label after selection and clears it on cancellation", () => {
  const view = setup(); const writes = [];
  Object.defineProperty(view.input, "value", { configurable: true, get: () => "selected files", set: value => writes.push(value) });
  view.choose([file("one.txt", "one"), file("two.txt", "two")]);
  expect(writes).toEqual([]);
  view.button("Cancel file sharing").click();
  expect(writes).toEqual([""]);
  view.controller.destroy();
});

it("keeps two distinct files private until confirmation, then revokes both", async () => {
  const view = setup(); const one = file("one.txt", "one"), two = file("two.txt", "two");
  view.choose([one, two]);
  expect(view.controller.getDisplayNames()).toEqual([]);
  expect(view.input.multiple).toBe(true);
  expect(one.arrayBuffer).not.toHaveBeenCalled(); expect(two.arrayBuffer).not.toHaveBeenCalled();
  expect(view.gateway.prepareResource).not.toHaveBeenCalled();
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledOnce());
  const reference = view.onResource.mock.calls[0][0];
  expect(reference.resourceId).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  expect(reference.additionalResources).toEqual([{ resourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    contentVersion: expect.stringMatching(/^[0-9a-f]{64}$/) }]);
  expect(view.gateway.prepareResource).toHaveBeenCalledTimes(2);
  expect(view.controller.getDisplayNames()).toEqual(["one.txt", "two.txt"]);
  expect(JSON.stringify(reference)).not.toContain("one.txt");
  view.button("Cancel file sharing").click();
  expect(view.controller.getDisplayNames()).toEqual([]);
  expect(view.onResource).toHaveBeenLastCalledWith(null);
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(2);
  view.controller.destroy();
});

it("rejects excess selection and revokes a partial group on upload failure", async () => {
  const view = setup();
  view.choose(Array.from({ length: 5 }, (_, index) => file(`${index}.txt`, "x")));
  expect(view.button("Confirm file sharing").disabled).toBe(true);
  view.choose([file("one.txt", "one"), file("two.txt", "two")]);
  view.gateway.appendResource.mockImplementationOnce(async () => ({ uploadedBytes: 3 }))
    .mockImplementationOnce(async () => { throw new Error("offline"); });
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Choose the files again"));
  expect(view.onResource).not.toHaveBeenCalled();
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(2);
  expect(document.querySelectorAll(".plugin-resource-file-list li")).toHaveLength(0);
  view.controller.destroy();
});

it("prepares Explorer selection as metadata and shares snapshots only after confirmation", async () => {
  const grants = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const resources = ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"];
  const version = "c".repeat(64);
  let index = 0;
  const projectFiles = {
    entries: vi.fn(async () => ["中文.zip", "next.txt"]),
    prepare: vi.fn(async (owner, relativePath) => ({ profile: "resource.local-file.draft1",
      grantId: grants[index++], relativePath, byteLength: 3, contentRead: false, confirmed: false, owner })),
    commit: vi.fn(async (owner, grantId) => { const position = grants.indexOf(grantId);
      const access = { owner, resourceId: resources[position], contentVersion: version };
      return { profile: "resource.local-file.draft1", confirmed: true, byteLength: 3,
        resourceId: resources[position], contentVersion: version, access }; }),
    cancel: vi.fn(async () => ({})),
  };
  const view = setup({ projectFiles });
  await vi.waitFor(() => expect(view.button("Use opened selection (2 files)")).toBeTruthy());
  expect(projectFiles.prepare).not.toHaveBeenCalled();
  expect(projectFiles.commit).not.toHaveBeenCalled();
  view.button("Use opened selection (2 files)").click();
  await vi.waitFor(() => expect(view.button("Confirm file sharing").disabled).toBe(false));
  expect(projectFiles.prepare).toHaveBeenCalledTimes(2);
  expect(projectFiles.commit).not.toHaveBeenCalled();
  expect(view.gateway.prepareResource).not.toHaveBeenCalled();
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledOnce());
  expect(projectFiles.commit).toHaveBeenCalledTimes(2);
  expect(view.onResource.mock.calls[0][0]).toMatchObject({ resourceId: resources[0],
    additionalResources: [{ resourceId: resources[1], contentVersion: version }] });
  view.button("Cancel file sharing").click();
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(2);
  view.controller.destroy();
});

it("reuses one Explorer file for a flexible tool while preserving its separate share confirmation", async () => {
  const name = "交接 & 单文件.txt";
  const grantId = "11111111-1111-4111-8111-111111111111";
  const resourceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const contentVersion = "c".repeat(64);
  const projectFiles = {
    entries: vi.fn(async () => [name]),
    prepare: vi.fn(async (owner, relativePath) => ({ profile: "resource.local-file.draft1", grantId,
      relativePath, byteLength: 3, contentRead: false, confirmed: false, owner })),
    commit: vi.fn(async owner => ({ profile: "resource.local-file.draft1", confirmed: true, byteLength: 3,
      resourceId, contentVersion, access: { owner, resourceId, contentVersion } })),
    cancel: vi.fn(async () => ({})),
  };
  const view = setup({ projectFiles, maxResources: 2 });
  const opened = await vi.waitFor(() => {
    const button = view.button(`Use opened file: ${name}`);
    expect(button?.hidden).toBe(false);
    return button;
  });
  expect(projectFiles.prepare).not.toHaveBeenCalled();
  opened.click();
  await vi.waitFor(() => expect(view.button("Confirm file sharing").disabled).toBe(false));
  expect(projectFiles.prepare).toHaveBeenCalledWith(expect.anything(), name);
  expect(projectFiles.commit).not.toHaveBeenCalled();
  expect(view.onResource).not.toHaveBeenCalled();
  view.button("Confirm file sharing").click();
  await vi.waitFor(() => expect(view.onResource).toHaveBeenCalledWith({ capabilityId: "archive.create", resourceId, contentVersion }));
  expect(projectFiles.commit).toHaveBeenCalledTimes(1);
  view.button("Cancel file sharing").click();
  expect(view.gateway.revokeResource).toHaveBeenCalledTimes(1);
  view.controller.destroy();
});

it("does not offer an opened single file to a tool that requires a pair", async () => {
  const projectFiles = { entries: vi.fn(async () => ["first.txt"]), prepare: vi.fn(), commit: vi.fn() };
  const view = setup({ projectFiles, minResources: 2, maxResources: 2 });
  await projectFiles.entries.mock.results[0].value;
  expect(view.button("Use opened file: first.txt")).toBeUndefined();
  expect(view.button("Confirm file sharing").disabled).toBe(true);
  expect(projectFiles.prepare).not.toHaveBeenCalled();
  expect(projectFiles.commit).not.toHaveBeenCalled();
  view.controller.destroy();
});
