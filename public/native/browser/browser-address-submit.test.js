import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor } from "@testing-library/dom";
import { setupBrowserApp } from "./browser-app.js";

let app;
afterEach(async () => { await app?.canDeactivate(); document.body.replaceChildren(); vi.unstubAllGlobals(); });

it("submits the captured address while preserving edits typed during the native request", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  let complete;
  const invoke = vi.fn(async (command, args) => {
    if (command === "browser_get_state") return { startupMode: "browser", session: { revision: 1, activeTab: "a", tabs: [{ id: "a", url: "https://example.org/old", title: "Original" }] } };
    if (args?.request?.kind === "status") return { surfaceRevision: 0, tabs: [{ id: "a", url: "https://example.org/old" }] };
    if (args?.request?.kind === "navigate") return new Promise(resolve => { complete = resolve; });
    return { revision: 2 };
  });
  const host = document.createElement("main"); document.body.append(host);
  app = setupBrowserApp({ invoke }); app.renderContent(host);
  await waitFor(() => expect(host.querySelector('[role="tab"]')).not.toBeNull());
  const input = host.querySelector(".browser-address"), form = input.form;
  input.focus();
  fireEvent.compositionStart(input);
  fireEvent.input(input, { target: { value: "正在输入" } });
  fireEvent.submit(form);
  expect(complete).toBeUndefined();
  fireEvent.compositionEnd(input);
  fireEvent.input(input, { target: { value: "example.org/first" } });
  fireEvent.submit(form);
  fireEvent.input(input, { target: { value: "newer draft" } });
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  expect(invoke).toHaveBeenCalledWith("browser_control", { request: { kind: "navigate", tab: "a", url: "https://example.org/first" } });
  complete();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("browser_save_session", expect.objectContaining({ tabs: [expect.objectContaining({ url: "https://example.org/first" })] })));
  expect(input.value).toBe("newer draft");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.value).toBe("https://example.org/first");
});

it("saves through the browser menu and uses the template loaded for the window on submit", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  const oldTemplate = "https://old.example.org/?q={query}";
  const template = "https://new.example.org/?lang=zh&q={query}";
  const invoke = vi.fn(async (command, args) => {
    if (command === "browser_get_state") return {
      startupMode: "browser", customSearchTemplate: oldTemplate,
      session: { revision: 1, activeTab: "a", tabs: [{ id: "a", url: "https://example.org/", title: "Start" }] },
    };
    if (command === "browser_set_custom_search_template") return args.template;
    if (args?.request?.kind === "status") return { surfaceRevision: 0, tabs: [{ id: "a", url: "https://example.org/" }] };
    return { revision: 2 };
  });
  const host = document.createElement("main");
  document.body.append(host);
  app = setupBrowserApp({ invoke });
  app.renderContent(host);
  await waitFor(() => expect(host.querySelector('[role="tab"]')).not.toBeNull());
  const navigations = () => invoke.mock.calls.filter(([, args]) => args?.request?.kind === "navigate").length;
  const initialNavigations = navigations();
  const options = host.querySelector(".browser-options");
  options.open = true;
  const settings = options.querySelector(".browser-custom-search");
  settings.open = true;
  const templateInput = settings.querySelector("input");
  expect(templateInput.value).toBe(oldTemplate);
  fireEvent.input(templateInput, { target: { value: template } });
  fireEvent.keyDown(templateInput, { key: "Enter" });
  await waitFor(() => expect(settings.open).toBe(false));
  expect(invoke).toHaveBeenCalledWith("browser_set_custom_search_template", { template });
  expect(navigations()).toBe(initialNavigations);

  const address = host.querySelector(".browser-address");
  fireEvent.input(address, { target: { value: "中文 + PDF?" } });
  fireEvent.submit(address.form);
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("browser_control", { request: {
    kind: "navigate", tab: "a", url: "https://new.example.org/?lang=zh&q=%E4%B8%AD%E6%96%87%20%2B%20PDF%3F",
  } }));
});
