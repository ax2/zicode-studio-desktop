// @vitest-environment node
import { expect, it } from "vitest";
import { selectInstalledShell } from "./verify-windows-installed-shell.mjs";

const host = new URL("http://127.0.0.1:57620");
const debug = new URL("http://127.0.0.1:57932");
const page = {
  type: "page",
  url: `${host.origin}/app/workspaces/example/sessions/example`,
  webSocketDebuggerUrl: `ws://${debug.host}/devtools/page/test`,
};

it("selects only the installed shell on the current Host origin", () => {
  const unrelated = { ...page, url: "https://example.com/" };
  const iframe = { ...page, type: "iframe" };
  expect(selectInstalledShell([unrelated, iframe], host, debug)).toBeNull();
  expect(selectInstalledShell([unrelated, iframe, page], host, debug)?.href).toBe(
    page.webSocketDebuggerUrl,
  );
  expect(() => selectInstalledShell([page, page], host, debug)).toThrow(/Multiple WebViews/);
});

it.each(["", "not a URL", undefined])("ignores unrelated transient pages with URL %s", (url) => {
  const transient = { ...page, url };
  expect(selectInstalledShell([transient], host, debug)).toBeNull();
  expect(selectInstalledShell([transient, page], host, debug)?.href).toBe(page.webSocketDebuggerUrl);
  expect(() => selectInstalledShell([transient, page, page], host, debug)).toThrow(/Multiple WebViews/);
});

it.each([
  "ws://127.0.0.1:59000/devtools/page/other-owner",
  "ws://example.com:57932/devtools/page/other-host",
  `ws://${debug.host}/devtools/browser/whole-browser`,
  `ws://${debug.host}/devtools/page/test?redirect=1`,
])("rejects an endpoint outside the selected private WebView: %s", (endpoint) => {
  expect(() =>
    selectInstalledShell([{ ...page, webSocketDebuggerUrl: endpoint }], host, debug),
  ).toThrow(/private WebView/);
});

it("can wait for a dedicated Explorer workspace while the regular shell already exists", () => {
  const explorer = {
    ...page,
    url: `${host.origin}/app/workspaces/example/sessions/tools-${"a".repeat(32)}?app=core.tools`,
    webSocketDebuggerUrl: `ws://${debug.host}/devtools/page/explorer`,
  };
  const isToolsRoute = (url) => /\/sessions\/tools-[0-9a-f]{32}$/.test(url.pathname);
  expect(selectInstalledShell([page], host, debug, isToolsRoute)).toBeNull();
  expect(selectInstalledShell([page, explorer], host, debug, isToolsRoute)?.href)
    .toBe(explorer.webSocketDebuggerUrl);
  expect(selectInstalledShell([page, explorer], host, debug, (url) => !isToolsRoute(url))?.href)
    .toBe(page.webSocketDebuggerUrl);
  expect(() => selectInstalledShell([page, explorer, explorer], host, debug, isToolsRoute))
    .toThrow(/Multiple WebViews/);
});
