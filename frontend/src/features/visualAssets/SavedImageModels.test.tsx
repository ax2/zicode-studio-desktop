import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLocale } from "@zicode/studio-sdk";
import { ImageModelSettings } from "./ImageModelSettings";
import { SavedImageModels } from "./SavedImageModels";
import type { ImageSettings } from "./outfit-types";

const original: ImageSettings = { baseUrl: "https://images.example.org/v1", model: "image-existing", requiresKey: true, size: "auto", quality: "auto" };
const second: ImageSettings = { ...original, baseUrl: "http://127.0.0.1:8188/v1", model: "local-manual", requiresKey: false };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setLocale("zh-CN"); vi.restoreAllMocks(); });

it("distinguishes a missing current credential from changing the endpoint", () => {
  setLocale("en");
  const request = vi.fn(async () => ({}));
  const view = render(<ImageModelSettings settings={original} configured={false} request={request} disabled={false}
    onSaved={() => {}} onBusyChange={() => {}} onEdit={() => {}} />);
  fireEvent.click(screen.getByText("Image model settings"));
  expect(screen.getByText("No key is configured for this endpoint.")).toBeTruthy();
  expect(screen.queryByText("A different endpoint needs its own API key.")).toBeNull();
  fireEvent.change(screen.getByLabelText("Image API base URL"), { target:{value:"https://second.example.test/v1"} });
  expect(screen.getByText("A different endpoint needs its own API key.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Image API base URL"), { target:{value:original.baseUrl} });
  view.rerender(<ImageModelSettings settings={original} configured request={request} disabled={false}
    onSaved={() => {}} onBusyChange={() => {}} onEdit={() => {}} />);
  expect(screen.getByText("A key is configured for this endpoint.")).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it("does not ask to replace settings when only the post-selection list refresh fails", async () => {
  setLocale("en");
  let reads = 0;
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles") {
      if (++reads === 2) throw new Error("list unavailable");
      return { profiles: [{ id: "one", name: "Existing", settings: original }, { id: "two", name: "Local", settings: second }], selectedProfileId: reads === 1 ? "one" : "two" };
    }
    if (action.kind === "selectModelProfile") return { settings: second, credentialConfigured: false, selectedProfileId: "two" };
    throw new Error("unexpected request");
  });
  const onSaved = vi.fn();
  render(<SavedImageModels settings={original} apiKey="" request={request} disabled={false} onSaved={onSaved} onEdit={() => {}} onBusyChange={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect((screen.getByLabelText("Active image model") as HTMLSelectElement).value).toBe("one"));
  fireEvent.change(screen.getByLabelText("Active image model"), { target: { value: "two" } });
  await screen.findByRole("alert");
  expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ settings: second }));
  expect(screen.queryByRole("button", { name: "Reload image settings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect(reads).toBe(3));
  expect(request.mock.calls.filter(([a]) => a.kind === "selectModelProfile")).toHaveLength(1);
});

it("recovers current settings explicitly after an uncertain model selection", async () => {
  setLocale("en");
  let failRead = true;
  let selected = "one";
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles")
      return { profiles: [{ id: "one", name: "Existing", settings: original }, { id: "two", name: "Local", settings: second }], selectedProfileId: selected };
    if (action.kind === "selectModelProfile") { selected = "two"; throw new Error("receipt lost"); }
    if (action.kind === "settings") {
      if (failRead) throw new Error("read failed");
      return { settings: second, credentialConfigured: false };
    }
    throw new Error("unexpected");
  });
  function Harness() {
    const [value, setValue] = useState(original);
    const [edited, setEdited] = useState(false);
    const [configured, setConfigured] = useState(true);
    return <><ImageModelSettings settings={value} configured={configured} request={request} disabled={false}
      onSaved={(result) => { setValue(result.settings); setConfigured(result.credentialConfigured); setEdited(false); }}
      onBusyChange={() => {}} onEdit={() => setEdited(true)} /><p>{edited ? "blocked" : "ready"}</p></>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByText("Image model settings"));
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect((screen.getByLabelText("Active image model") as HTMLSelectElement).value).toBe("one"));
  fireEvent.change(screen.getByLabelText("Active image model"), { target: { value: "two" } });
  await screen.findByRole("alert");
  expect(screen.getByText("blocked")).toBeTruthy();
  expect((screen.getByLabelText("Image model ID") as HTMLInputElement).value).toBe(original.model);
  fireEvent.click(screen.getByRole("button", { name: "Reload image settings" }));
  await waitFor(() => expect(request.mock.calls.filter(([a]) => a.kind === "settings")).toHaveLength(1));
  expect(screen.getByText("blocked")).toBeTruthy();
  expect((screen.getByLabelText("Image model ID") as HTMLInputElement).value).toBe(original.model);
  failRead = false;
  fireEvent.click(screen.getByRole("button", { name: "Reload image settings" }));
  await screen.findByText("ready");
  expect((screen.getByLabelText("Image model ID") as HTMLInputElement).value).toBe(second.model);
  expect(request.mock.calls.filter(([a]) => a.kind === "selectModelProfile")).toHaveLength(1);
});

it("loads and selects named image models without generation or changing manual local model support", async () => {
  setLocale("en");
  const profiles = [{ id: "one", name: "Existing", settings: original }, { id: "two", name: "Local", settings: second }];
  let selected = "one";
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles") return { profiles, selectedProfileId: selected };
    if (action.kind === "selectModelProfile") { selected = String(action.id); return { settings: second, credentialConfigured: false, selectedProfileId: selected }; }
    throw new Error("unexpected request");
  });
  const onSaved = vi.fn(), onEdit = vi.fn(), onBusyChange = vi.fn();
  render(<SavedImageModels settings={original} apiKey="" request={request} disabled={false} onSaved={onSaved} onEdit={onEdit} onBusyChange={onBusyChange} />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("one"));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "two" } });
  await waitFor(() => expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ settings: second, credentialConfigured: false })));
  expect(request.mock.calls.map(([action]) => action.kind)).toEqual(["modelProfiles", "selectModelProfile", "modelProfiles"]);
  expect(onEdit).toHaveBeenCalledOnce();
  expect(profiles[0].settings).toEqual(original);
});

it("saves a named model explicitly and removal preserves active settings", async () => {
  setLocale("en");
  let profiles: Array<{ id: string; name: string; settings: ImageSettings }> = [];
  let selected = "";
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles") return { profiles, selectedProfileId: selected };
    if (action.kind === "saveModelProfile") {
      selected = "new"; profiles = [{ id: selected, name: String(action.name), settings: original }];
      return { settings: original, credentialConfigured: true, selectedProfileId: selected };
    }
    if (action.kind === "removeModelProfile") { profiles = []; selected = ""; return { settings: original, credentialConfigured: true, selectedProfileId: null }; }
    throw new Error("unexpected request");
  });
  const onSaved = vi.fn();
  render(<SavedImageModels settings={original} apiKey="" request={request} disabled={false} onSaved={onSaved} onEdit={() => {}} onBusyChange={() => {}} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Saved model name" }), { target: { value: "My image model" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and use this model" }));
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("new"));
  expect(request).toHaveBeenCalledWith({ kind: "saveModelProfile", name: "My image model", settings: original, apiKey: null });
  vi.spyOn(globalThis, "confirm").mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove saved model" }));
  await waitFor(() => expect(request).toHaveBeenCalledWith({ kind: "removeModelProfile", id: "new", confirmed: true }));
  await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(""));
  expect(onSaved).toHaveBeenLastCalledWith(expect.objectContaining({ settings: original, credentialConfigured: true }));
});

it("applies the selected profile to the editable form and clears a pending typed key", async () => {
  setLocale("en");
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles") return { profiles: [{ id: "local", name: "Local", settings: second }], selectedProfileId: "local" };
    if (action.kind === "selectModelProfile") return { settings: second, credentialConfigured: false, selectedProfileId: "local" };
    throw new Error("unexpected request");
  });
  render(<ImageModelSettings settings={original} configured request={request} disabled={false} onSaved={() => {}} onBusyChange={() => {}} onEdit={() => {}} />);
  fireEvent.click(screen.getByText("Image model settings"));
  fireEvent.change(screen.getByLabelText("API key (stored on this computer)"), { target: { value: "fixture-unsaved-image-key" } });
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect((screen.getByLabelText("Active image model") as HTMLSelectElement).disabled).toBe(false));
  fireEvent.change(screen.getByLabelText("Active image model"), { target: { value: "local" } });
  await waitFor(() => expect((screen.getByLabelText("Image model ID") as HTMLInputElement).value).toBe("local-manual"));
  expect((screen.getByLabelText("Image API base URL") as HTMLInputElement).value).toBe(second.baseUrl);
  expect((screen.getByLabelText("Endpoint requires an API key") as HTMLInputElement).checked).toBe(false);
  expect(request.mock.calls.some(([action]) => action.apiKey === "fixture-unsaved-image-key")).toBe(false);
});

it.each([
  ["Save image model settings", "saveSettings"],
  ["Save and use this model", "saveModelProfile"],
])("requires a new key after changing the image endpoint in %s", async (button, kind) => {
  setLocale("en");
  const updated = { ...original, baseUrl: "https://other-images.example.org/v1" };
  const request = vi.fn(async (action: Record<string, unknown>) => {
    if (action.kind === "modelProfiles") return { profiles: [], selectedProfileId: null };
    return { settings: updated, credentialConfigured: false };
  });
  const onSaved = vi.fn();
  render(<ImageModelSettings settings={original} configured request={request} disabled={false}
    onSaved={onSaved} onBusyChange={() => {}} onEdit={() => {}} />);
  fireEvent.click(screen.getByText("Image model settings"));
  const key = screen.getByLabelText<HTMLInputElement>("API key (stored on this computer)");
  fireEvent.change(key, { target: { value: "synthetic-draft" } });
  fireEvent.change(screen.getByLabelText("Image model ID"), { target: { value: "image-renamed" } });
  expect(key.value).toBe("synthetic-draft");
  fireEvent.change(screen.getByLabelText("Image API base URL"), { target: { value: updated.baseUrl } });
  expect(key.value).toBe("");
  fireEvent.change(screen.getByLabelText("Saved model name"), { target: { value: "Other endpoint" } });
  fireEvent.click(screen.getByRole("button", { name: button }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    kind, settings: { ...updated, model: "image-renamed" }, apiKey: null,
  }));
});

it("clears a pending key when the endpoint stops requiring one", async () => {
  setLocale("en");
  const noKey = { ...original, requiresKey: false };
  const request = vi.fn(async (_action: Record<string, unknown>) => ({ settings: noKey, credentialConfigured: false }));
  const onSaved = vi.fn();
  render(<ImageModelSettings settings={original} configured request={request} disabled={false}
    onSaved={onSaved} onBusyChange={() => {}} onEdit={() => {}} />);
  fireEvent.click(screen.getByText("Image model settings"));
  fireEvent.change(screen.getByLabelText("API key (stored on this computer)"), { target: { value: "synthetic-draft" } });
  const requiresKey = screen.getByLabelText("Endpoint requires an API key");
  fireEvent.click(requiresKey);
  expect(screen.queryByLabelText("API key (stored on this computer)")).toBeNull();
  fireEvent.click(requiresKey);
  expect(screen.getByLabelText<HTMLInputElement>("API key (stored on this computer)").value).toBe("");
  fireEvent.click(requiresKey);
  fireEvent.click(screen.getByRole("button", { name: "Save image model settings" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith({ kind: "saveSettings", settings: noKey, apiKey: null });
});

it("only removes the selected profile after a current confirmation", async () => {
  setLocale("en");
  const settings = { profiles: [{ id: "selected", name: "Local", settings: original }], selectedProfileId: "selected" };
  const request = vi.fn(async (action: Record<string, unknown>) =>
    action.kind === "modelProfiles" ? settings : { settings: original, selectedProfileId: null });
  const next = vi.fn(request.getMockImplementation()!);
  const props = { settings: original, apiKey: "", disabled: false, onSaved: vi.fn(), onEdit: vi.fn(), onBusyChange: vi.fn() };
  const view = render(<SavedImageModels {...props} request={request} />);
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await screen.findByRole("option", { name: /Local/ });
  let answer!: (allowed: boolean) => void;
  const confirm = vi.fn(() => new Promise<boolean>(resolve => { answer = resolve; }));
  vi.stubGlobal("confirm", confirm);
  const remove = screen.getByRole("button", { name: "Remove saved model" });
  fireEvent.click(remove);
  fireEvent.click(remove);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => answer(false));
  expect(props.onEdit).not.toHaveBeenCalled();
  fireEvent.click(remove);
  view.rerender(<SavedImageModels {...props} request={next} />);
  await act(async () => answer(true));
  expect(request).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Load saved models" }));
  await waitFor(() => expect(remove.closest("fieldset")?.disabled).toBe(false));
  fireEvent.click(remove);
  await act(async () => answer(true));
  expect(next.mock.calls.filter(([action]) => action.kind === "removeModelProfile")).toEqual([
    [{ kind: "removeModelProfile", id: "selected", confirmed: true }],
  ]);
  fireEvent.click(remove);
  view.unmount();
  await act(async () => answer(true));
  expect(next.mock.calls.filter(([action]) => action.kind === "removeModelProfile")).toHaveLength(1);
});