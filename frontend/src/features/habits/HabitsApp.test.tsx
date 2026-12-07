import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHabitsApp, HabitsMain } from "./HabitsApp";
import { createHabitsStore, type HabitsGateway } from "./habitsStore";

function stubGateway(overrides: Partial<HabitsGateway> = {}): HabitsGateway {
  return {
    list: vi.fn(async () => ({ habits: [], entries: [] })),
    upsert: vi.fn(async () => ({
      habit: {
        id: "h1",
        name: "Read",
        emoji: "📖",
        color: "#4f8cff",
        createdAt: "",
        archived: false,
      },
    })),
    toggle: vi.fn(async () => ({ entry: null })),
    remove: vi.fn(async () => ({ removed: true })),
    ...overrides,
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

it("keeps inactive scope changes local and loads when the app is opened", async () => {
  const gateway = stubGateway();
  const app = createHabitsApp({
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
  let complete: (value: Awaited<ReturnType<HabitsGateway["list"]>>) => void = () => {};
  const gateway = stubGateway({
    list: vi.fn(
      () =>
        new Promise<Awaited<ReturnType<HabitsGateway["list"]>>>((resolve) => {
          complete = resolve;
        }),
    ),
  });
  const store = createHabitsStore({
    gateway,
    getTarget: () => ({ sceneId: "programming", workspaceId: "isolated" }),
    notify: vi.fn(),
  });
  const pending = store.getState().load();
  store.getState().resetScope();
  complete({
    habits: [
      { id: "old", name: "Old workspace", emoji: "", color: "", createdAt: "", archived: false },
    ],
    entries: [],
  });
  await pending;
  expect(store.getState().busy).toBe(false);
  expect(store.getState().habits).toEqual([]);
});

describe("habits composer", () => {
  it("adds a habit when the composer form is submitted", async () => {
    const gateway = stubGateway();
    const store = createHabitsStore({
      gateway,
      getTarget: () => ({ sceneId: "programming", workspaceId: "ws-1" }),
      notify: vi.fn(),
    });
    const { container } = render(<HabitsMain store={store} />);
    await waitFor(() => expect(store.getState().busy).toBe(false));
    const input = container.querySelector(".habits-name-input") as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, "Meditate");
    input.dispatchEvent(new Event("input", { bubbles: true }));

    const form = container.querySelector(".habits-composer-row") as HTMLFormElement;
    form.requestSubmit();

    await waitFor(() => expect(gateway.upsert).toHaveBeenCalled());
  });
});

it("submits from sandbox-safe clicks and prevents duplicate save while pending", async () => {
  const habit = {
    id: "h1",
    name: "Read",
    emoji: "📖",
    color: "#4f8cff",
    createdAt: "",
    archived: false,
  };
  let finish: (value: { habit: typeof habit }) => void = () => {};
  const gateway = stubGateway({
    list: vi.fn(async () => ({ habits: [habit], entries: [] })),
    upsert: vi.fn(
      () =>
        new Promise<{ habit: typeof habit }>((resolve) => {
          finish = resolve;
        }),
    ),
  });
  const store = createHabitsStore({
    gateway,
    getTarget: () => ({ sceneId: "s", workspaceId: "w" }),
    notify: vi.fn(),
  });
  const { container } = render(<HabitsMain store={store} />);
  await waitFor(() => expect(container.querySelector(".habits-item-head button")).not.toBeNull());
  fireEvent.click(container.querySelector(".habits-item-head button") as HTMLButtonElement);
  const input = container.querySelector(".habits-edit input") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Updated" } });
  const save = container.querySelector(".habits-edit button[type=submit]") as HTMLButtonElement;
  fireEvent.click(save);
  fireEvent.click(save);
  expect(gateway.upsert).toHaveBeenCalledTimes(1);
  expect(gateway.upsert).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ id: "h1", name: "Updated" }),
  );
  await act(async () => finish({ habit }));
});

it("submits Enter for create and edit, but ignores IME composition", async () => {
  const habit = {
    id: "h1",
    name: "Read",
    emoji: "📖",
    color: "#4f8cff",
    createdAt: "",
    archived: false,
  };
  const gateway = stubGateway({ list: vi.fn(async () => ({ habits: [habit], entries: [] })) });
  const store = createHabitsStore({
    gateway,
    getTarget: () => ({ sceneId: "s", workspaceId: "w" }),
    notify: vi.fn(),
  });
  const { container } = render(<HabitsMain store={store} />);
  await waitFor(() => expect(container.querySelector(".habits-item-head button")).not.toBeNull());
  const create = container.querySelector(".habits-composer-row input") as HTMLInputElement;
  fireEvent.change(create, { target: { value: "New habit" } });
  fireEvent.keyDown(create, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(gateway.upsert).not.toHaveBeenCalled();
  fireEvent.keyDown(create, { key: "Enter", keyCode: 13 });
  await waitFor(() => expect(gateway.upsert).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(store.getState().busy).toBe(false));
  fireEvent.click(container.querySelector(".habits-item-head button") as HTMLButtonElement);
  const edit = container.querySelector(".habits-edit input") as HTMLInputElement;
  fireEvent.change(edit, { target: { value: "Changed" } });
  fireEvent.keyDown(edit, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(gateway.upsert).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(edit, { key: "Enter", keyCode: 13 });
  await waitFor(() => expect(gateway.upsert).toHaveBeenCalledTimes(2));
  expect(gateway.upsert).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ id: "h1", name: "Changed" }),
  );
});

it("creates a habit from a click without relying on native form submission", async () => {
  const gateway = stubGateway();
  const store = createHabitsStore({
    gateway,
    getTarget: () => ({ sceneId: "s", workspaceId: "w" }),
    notify: vi.fn(),
  });
  const { container } = render(<HabitsMain store={store} />);
  await waitFor(() => expect(store.getState().busy).toBe(false));
  fireEvent.change(container.querySelector(".habits-composer-row input") as HTMLInputElement, {
    target: { value: "Create by click" },
  });
  fireEvent.click(
    container.querySelector(".habits-composer-row button[type=submit]") as HTMLButtonElement,
  );
  await waitFor(() => expect(gateway.upsert).toHaveBeenCalledTimes(1));
  expect(gateway.upsert).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ name: "Create by click" }),
  );
});
