import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWatchApp, WatchMain } from "./WatchApp";
import { createWatchStore, type WatchGateway, WatchHttpGateway } from "./watchStore";

function stubGateway(overrides: Partial<WatchGateway> = {}): WatchGateway {
  return {
    list: vi.fn(async () => ({ items: [] })),
    add: vi.fn(async () => ({
      item: {
        id: "w1",
        name: "Example",
        url: "https://example.com/",
        changeCount: 0,
        createdAt: "",
      },
    })),
    update: vi.fn(async () => ({
      item: {
        id: "w1",
        name: "Example",
        url: "https://example.com/",
        changeCount: 0,
        createdAt: "",
      },
    })),
    check: vi.fn(async () => ({
      id: "w1",
      changed: true,
      hash: "abc",
      contentLength: 10,
      checkedAt: "x",
    })),
    remove: vi.fn(async () => ({ removed: true })),
    ...overrides,
  };
}

it("keeps inactive scope changes local and loads when the app is opened", async () => {
  const gateway = stubGateway();
  const app = createWatchApp({
    gateway,
    getTarget: () => ({ sceneId: "programming", workspaceId: "isolated" }),
    notify: vi.fn(),
  });
  await app.setTarget();
  expect(gateway.list).not.toHaveBeenCalled();
  const container = document.createElement("div");
  document.body.append(container);
  act(() => app.renderContent(container));
  await waitFor(() => expect(gateway.list).toHaveBeenCalledTimes(1));
  await act(async () => {
    app.deactivate();
    await app.setTarget();
  });
  expect(gateway.list).toHaveBeenCalledTimes(1);
  act(() => app.destroy());
});

it("rejects a late list response after a scope reset", async () => {
  let complete: (value: Awaited<ReturnType<WatchGateway["list"]>>) => void = () => {};
  const gateway = stubGateway({
    list: vi.fn(
      () =>
        new Promise<Awaited<ReturnType<WatchGateway["list"]>>>((resolve) => {
          complete = resolve;
        }),
    ),
  });
  const store = createWatchStore({
    gateway,
    getTarget: () => ({ sceneId: "programming", workspaceId: "isolated" }),
    notify: vi.fn(),
  });
  const pending = store.getState().load();
  store.getState().resetScope();
  complete({
    items: [
      {
        id: "old",
        name: "Old workspace",
        url: "https://example.com/",
        changeCount: 0,
        createdAt: "",
      },
    ],
  });
  await pending;
  expect(store.getState().busy).toBe(false);
  expect(store.getState().items).toEqual([]);
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("watch composer", () => {
  it("adds a watcher when the composer form is submitted", async () => {
    const gateway = stubGateway();
    const store = createWatchStore({
      gateway,
      getTarget: () => ({ sceneId: "programming", workspaceId: "ws-1" }),
      notify: vi.fn(),
    });
    const { container } = render(<WatchMain store={store} />);
    await waitFor(() => expect(store.getState().busy).toBe(false));

    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    const nameInput = container.querySelector(".watch-name-input") as HTMLInputElement;
    setter?.call(nameInput, "Example");
    nameInput.dispatchEvent(new Event("input", { bubbles: true }));
    const urlInput = container.querySelector(".watch-url-input") as HTMLInputElement;
    setter?.call(urlInput, "https://example.com/");
    urlInput.dispatchEvent(new Event("input", { bubbles: true }));

    const form = container.querySelector(".watch-composer-row") as HTMLFormElement;
    form.requestSubmit();

    await waitFor(() => expect(gateway.add).toHaveBeenCalled());
  });
});

const saved = {
  id: "w1",
  name: "Saved",
  url: "https://example.com/",
  lastCheckedAt: "2026-12-08T00:00:00Z",
  changeCount: 9,
  createdAt: "",
};
function fixture(gateway: WatchGateway) {
  return createWatchStore({
    gateway,
    getTarget: () => ({ sceneId: "programming", workspaceId: "isolated" }),
    notify: vi.fn(),
  });
}

it("shows saved history and local removal offline, rechecking grants without fetching pages", async () => {
  let allowed = false;
  const gateway = stubGateway({ list: async () => ({ items: [saved], networkAllowed: allowed }) });
  const store = fixture(gateway);
  const { container } = render(<WatchMain store={store} />);
  await waitFor(() => expect(store.getState().networkAllowed).toBe(false));
  expect(container.textContent).toContain("Saved");
  expect(container.textContent).toContain("9");
  expect(container.querySelector("form, a")).toBeNull();
  const buttons = container.querySelectorAll("button");
  expect(buttons).toHaveLength(2);
  expect(buttons[1].getAttribute("aria-label")).toContain("Saved");
  await store.getState().checkAll();
  await store.getState().check(saved.id);
  allowed = true;
  fireEvent.click(buttons[0]);
  await waitFor(() => expect(container.querySelector("form")).not.toBeNull());
  expect(gateway.check).not.toHaveBeenCalled();
});

it("rereads local history on denied checks, removes offline and clears revoked storage", async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ items: [saved], networkAllowed: true }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ items: [saved], networkAllowed: false }))
    .mockResolvedValueOnce(Response.json({ removed: true }))
    .mockResolvedValueOnce(Response.json({ items: [], networkAllowed: false }))
    .mockResolvedValueOnce(Response.json({ items: [saved], networkAllowed: true }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }));
  const store = fixture(new WatchHttpGateway({ fetchImpl }));
  const api = store.getState();
  await api.load();
  await api.check(saved.id);
  expect(store.getState()).toMatchObject({ items: [saved], networkAllowed: false });
  await api.remove(saved.id);
  expect(fetchImpl.mock.calls[3][0]).toContain("/v2/watch/remove");
  expect(store.getState().items).toEqual([]);
  await api.load();
  api.startEdit(saved);
  await api.load();
  expect(store.getState()).toMatchObject({
    items: [],
    results: {},
    editingId: null,
    draftName: "",
    accessDenied: true,
    networkAllowed: false,
  });
});

it.each([
  "check",
  "checkAll",
] as const)("ignores late %s after a workspace switch", async (method) => {
  const gateway = stubGateway({ list: async () => ({ items: [saved] }) });
  const store = fixture(gateway);
  await store.getState().load();
  const pending = store.getState()[method](saved.id);
  store.getState().resetScope();
  await pending;
  expect(gateway.check).toHaveBeenCalledOnce();
  expect(store.getState()).toMatchObject({ items: [], results: {}, busy: false });
});
