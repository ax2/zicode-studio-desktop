import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/dom";
import { setupWindowChrome } from "./window-chrome.js";
let view;
afterEach(() => { view?.dispose(); view = null; document.body.replaceChildren(); });
function setup(invoke = vi.fn(async () => ({ maximized: false, fullscreen: false }))) {
  document.body.innerHTML = '<div class="app-layout"><div class="session-header"><button class="existing">Existing tool</button><div id="page-header-actions"><div class="browser-tab-strip"><button role="tab"><span>Open tab</span></button></div></div></div></div>';
  const report = vi.fn(); view = setupWindowChrome({ invoke, report }); return { invoke, report };
}
it("shares controls outside the changing page content and calls only the owning window command", async () => {
  const h = setup(); const close = document.querySelector('[data-window-action="close"]');
  expect(document.querySelectorAll('.window-control')).toHaveLength(3); expect(close.getAttribute('aria-label')).toBeTruthy();
  expect(close.closest('.window-controls').parentElement).toBe(document.querySelector('.app-layout'));
  expect(document.querySelector('.session-header .window-controls-slot').childElementCount).toBe(0);
  close.click(); await waitFor(() => expect(h.invoke).toHaveBeenCalledWith('desktop_window_control', { action: 'close' }));
  document.body.dataset.activePlugin = 'com.zicode.notes'; expect(close.isConnected).toBe(true);
});
it("keeps the native caption drag region outside the reserved slot and every window control", () => {
  const styles = readFileSync("public/native/workspace/window-chrome.css", "utf8");
  expect(styles).toMatch(/\.window-controls-slot\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  expect(styles).toMatch(/\.window-controls\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
  expect(styles).toMatch(/\.window-controls-slot\s*\{[^}]*flex:\s*0 0 calc\(var\(--control-height-sm\) \* 3\)/);
  expect(styles).not.toMatch(/window-control[^{}]*\{[^}]*display:\s*none/);
  expect(styles).not.toContain('data-keyboard-expanded');
  expect(styles).toMatch(/\.window-drag-handle\s*\{[^}]*-webkit-app-region:\s*drag;/);
  expect(styles).toMatch(/\.browser-tabs, \.notes-editor-toolbar\s*\)\s*\{[^}]*-webkit-app-region:\s*drag;/);
  expect(styles).toMatch(/#page-header-actions \*\s*\{[^}]*-webkit-app-region:\s*no-drag;/);
});
it("keeps drag gestures out of tool buttons and tab content", () => {
  const h = setup(); h.invoke.mockClear();
  const press = (selector, button = 0) => document.querySelector(selector).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button, detail: 1 }));
  expect(press('.existing')).toBe(true);
  expect(press('[role="tab"] span')).toBe(true);
  expect(press('.browser-tab-strip', 2)).toBe(true);
  expect(h.invoke).not.toHaveBeenCalled();
  expect(document.querySelector('#page-header-actions').previousElementSibling.matches('.window-drag-handle')).toBe(true);
  expect(press('.session-header')).toBe(false);
  expect(press('.window-drag-handle')).toBe(false);
  expect(press('.browser-tab-strip')).toBe(false);
  expect(h.invoke.mock.calls).toEqual([
    ['desktop_window_control', { action: 'drag' }],
    ['desktop_window_control', { action: 'drag' }],
    ['desktop_window_control', { action: 'drag' }],
  ]);
});
it("coalesces repeated clicks while a native maximize is pending and reports errors", async () => {
  let finish; const h = setup(vi.fn(action => action === 'unused' ? undefined : Promise.resolve({ maximized: false, fullscreen: false })));
  await view.refresh(); h.invoke.mockImplementation((_command, { action }) => action === 'toggleMaximize' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ maximized: true, fullscreen: false }));
  const max = document.querySelector('[data-window-action="toggleMaximize"]'); max.click(); max.click(); finish({});
  await waitFor(() => expect(max.innerHTML).toContain('M9 5'));
  expect(h.invoke.mock.calls.filter(([, arg]) => arg.action === 'toggleMaximize')).toHaveLength(1);
  h.invoke.mockRejectedValueOnce(Error('Native failure')); max.click(); await waitFor(() => expect(h.report).toHaveBeenCalledOnce());
});
it("does not add desktop window actions to ordinary web clients", () => {
  document.body.innerHTML = '<div class="app-layout"><div class="session-header"></div></div>'; setupWindowChrome({ invoke: null }); expect(document.querySelector('.window-controls')).toBeNull();
});
