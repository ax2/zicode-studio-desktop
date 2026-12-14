import { expect, it, vi } from "vitest";
import { createBrowserSearchSettings } from "./browser-search-settings.js";
it("waits for loading and saves only after a deliberate selection", async () => {
  const save = vi.fn(async id => id); const settings = createBrowserSearchSettings({ save, report: vi.fn() });
  const select = settings.element.querySelector("select"); expect(select.disabled).toBe(true);
  settings.initialize("baidu"); expect(select.value).toBe("baidu"); expect(save).not.toHaveBeenCalled();
  select.value = "google"; select.dispatchEvent(new Event("change")); expect(select.disabled).toBe(true);
  await vi.waitFor(() => expect(select.disabled).toBe(false)); expect(settings.value()).toBe("google"); expect(save).toHaveBeenCalledWith("google");
});
it("restores the previous provider when saving fails", async () => {
  const report = vi.fn(); const settings = createBrowserSearchSettings({ save: async () => { throw new Error("disk error"); }, report });
  settings.initialize("duckDuckGo"); const select = settings.element.querySelector("select"); select.value = "bing"; select.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(select.disabled).toBe(false)); expect(select.value).toBe("duckDuckGo"); expect(settings.value()).toBe("duckDuckGo"); expect(report).toHaveBeenCalledOnce();
});

it("previews the encoded address without saving and preserves the previous template on cancel or failure", async () => {
  const previous = "https://old.example/?q={query}";
  const next = "https://new.example/?key={query}";
  const saveTemplate = vi.fn().mockRejectedValueOnce(new Error("disk error")).mockImplementation(async value => value);
  const report = vi.fn();
  const settings = createBrowserSearchSettings({ save: vi.fn(), saveTemplate, report });
  const menu = settings.element.querySelector("details");
  const form = menu.querySelector("form");
  const input = form.querySelector("input");
  const [apply, remove, cancel] = form.querySelectorAll("button");
  const edit = value => {
    menu.open = true;
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  const submit = () => form.dispatchEvent(new Event("submit", { cancelable: true }));
  settings.initialize("google", previous);
  edit(next);
  const preview = new URL(form.querySelector("output").textContent);
  expect(preview).toMatchObject({ origin: "https://new.example" });
  expect(preview.searchParams.get("key")).toBe("Studio 笔记 + PDF");
  expect(saveTemplate).not.toHaveBeenCalled();
  cancel.click();
  expect(input.value).toBe(previous);
  expect(settings.template()).toBe(previous);

  edit(next);
  submit();
  await vi.waitFor(() => expect(report).toHaveBeenCalledOnce());
  expect(apply.disabled).toBe(false);
  expect(settings.template()).toBe(previous);

  submit();
  await vi.waitFor(() => expect(settings.template()).toBe(next));
  expect(saveTemplate).toHaveBeenCalledWith(next);
  remove.click();
  await vi.waitFor(() => expect(settings.template()).toBeNull());
  expect(saveTemplate).toHaveBeenLastCalledWith(null);
  expect(settings.value()).toBe("google");
});
