import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { WatchMain } from "./WatchApp";
import { createWatchPluginGateway } from "./watchPluginGateway";
import { createWatchStore } from "./watchStore";

const saved = {
  id: "saved-id",
  name: "Saved subscription",
  url: "https://example.com/",
  lastCheckedAt: "2026-10-01T12:00:00Z",
  lastHash: "saved-hash",
  changeCount: 9,
  createdAt: "2026-09-01T12:00:00Z",
};
const scope = { sceneId: "scene", workspaceId: "workspace" };
const denied = () => Object.assign(new Error("Not granted"), { code: "permission_denied" });

beforeEach(() => setLocale("en"));
afterEach(cleanup);

it("sends only the fields declared by each package capability", async () => {
  const invoke = vi.fn().mockResolvedValue({ items: [saved] });
  const gateway = createWatchPluginGateway({ capabilities: { invoke } });
  expect(await gateway.list(scope)).toEqual({ items: [saved], networkAllowed: false });
  await gateway.add(scope, saved.name, saved.url);
  await gateway.update(scope, saved);
  await gateway.check(scope, saved.id);
  await gateway.remove(scope, saved.id);
  expect(invoke.mock.calls).toEqual([
    ["watch.list", {}],
    ["watch.add", { name: saved.name, url: saved.url }],
    ["watch.update", { id: saved.id, name: saved.name, url: saved.url }],
    ["watch.check", { id: saved.id }],
    ["watch.remove", { id: saved.id }],
  ]);
});

it("keeps saved history after network denial and resumes checking after refresh", async () => {
  let storage = true;
  let network = true;
  const invoke = vi.fn(async (id: string) => {
    if (!storage) throw denied();
    if (id === "watch.list") return { items: [saved], networkAllowed: network };
    if (!network) throw denied();
    return { id: saved.id, checkedAt: saved.lastCheckedAt, changed: true, hash: "new" };
  });
  const store = createWatchStore({
    gateway: createWatchPluginGateway({ capabilities: { invoke } }),
    getTarget: () => scope,
    notify: vi.fn(),
  });
  const view = render(<WatchMain store={store} sandboxed />);
  const check = () => view.getByRole("button", { name: `Check now ${saved.name}` });
  const refresh = () => view.getByRole("button", { name: "Refresh permissions" });
  await waitFor(() => expect(store.getState().items).toEqual([saved]));

  network = false;
  fireEvent.click(check());
  await waitFor(() => expect(store.getState().networkAllowed).toBe(false));
  expect(store.getState().items).toEqual([saved]);
  expect(view.getByText(/Changes: 9/)).toBeTruthy();
  expect(view.queryByRole("link")).toBeNull();
  expect(view.queryByRole("button", { name: /Check now/ })).toBeNull();

  network = true;
  fireEvent.click(refresh());
  await waitFor(() => expect(check()).toBeTruthy());
  expect(invoke.mock.calls.filter(([id]) => id === "watch.check")).toHaveLength(1);
  fireEvent.click(check());
  await waitFor(() => expect(view.getByText(/Changed ·/)).toBeTruthy());
  await waitFor(() => expect(store.getState().busy).toBe(false));

  storage = false;
  fireEvent.click(check());
  await waitFor(() => expect(store.getState().accessDenied).toBe(true));
  expect(view.queryByText(saved.name)).toBeNull();
  expect(store.getState().items).toEqual([]);
});

it("adds by click and saves by Enter without relying on sandbox form submission", async () => {
  const invoke = vi.fn(async (id: string) => {
    if (id === "watch.list") return { items: [saved], networkAllowed: true };
    return { item: saved };
  });
  const store = createWatchStore({
    gateway: createWatchPluginGateway({ capabilities: { invoke } }),
    getTarget: () => scope,
    notify: vi.fn(),
  });
  const view = render(<WatchMain store={store} sandboxed />);
  await waitFor(() => expect(store.getState().items).toEqual([saved]));
  fireEvent.change(view.getByRole("textbox", { name: "Watch name" }), {
    target: { value: "New" },
  });
  fireEvent.change(view.getByRole("textbox", { name: "Page URL" }), {
    target: { value: "example.com" },
  });
  const add = view.getByRole("button", { name: "Add watcher" });
  expect(add.getAttribute("type")).toBe("button");
  fireEvent.click(add);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("watch.add", { name: "New", url: "https://example.com" }),
  );
  await waitFor(() => expect(store.getState().busy).toBe(false));
  fireEvent.click(view.getByRole("button", { name: `Edit ${saved.name}` }));
  const edit = view.getAllByRole("textbox", { name: "Watch name" })[1];
  fireEvent.change(edit, { target: { value: "Updated" } });
  fireEvent.keyDown(edit, { key: "Enter", isComposing: true });
  expect(invoke).not.toHaveBeenCalledWith("watch.update", expect.anything());
  fireEvent.keyDown(edit, { key: "Enter" });
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("watch.update", {
      id: saved.id,
      name: "Updated",
      url: saved.url,
    }),
  );
});

it("checks selected stored subscriptions one at a time and stops the batch after revocation", async () => {
  let checking = false;
  const invoke = vi.fn(async (_operation: string, input: Record<string, string>) => {
    expect(checking).toBe(false);
    checking = true;
    await Promise.resolve();
    checking = false;
    if (input.id === "revoked") throw denied();
    return { id: input.id };
  });
  const gateway = createWatchPluginGateway({ capabilities: { invoke } });
  const results = await gateway.checkMany?.(scope, ["first", "revoked", "not-called"]);
  expect(results).toEqual([
    { status: "fulfilled", value: { id: "first" } },
    { status: "rejected", reason: expect.any(Error) },
  ]);
  expect(invoke.mock.calls).toEqual([
    ["watch.check", { id: "first" }],
    ["watch.check", { id: "revoked" }],
  ]);
});

it("keeps deletion behind the explicit View confirmation", async () => {
  const invoke = vi.fn(async (id: string) => {
    if (id === "watch.list") return { items: [saved], networkAllowed: false };
    return { removed: true };
  });
  const confirmDelete = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const store = createWatchStore({
    gateway: createWatchPluginGateway({ capabilities: { invoke } }),
    getTarget: () => scope,
    notify: vi.fn(),
  });
  const view = render(<WatchMain store={store} sandboxed confirmDelete={confirmDelete} />);
  const remove = await view.findByRole("button", { name: "Delete Saved subscription" });
  fireEvent.click(remove);
  await waitFor(() => expect(confirmDelete).toHaveBeenCalledTimes(1));
  expect(invoke).not.toHaveBeenCalledWith("watch.remove", expect.anything());
  fireEvent.click(remove);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("watch.remove", { id: saved.id }));
});
