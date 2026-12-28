import { afterEach, expect, it } from "vitest";
import { setupCompactHeader, updateConnectionIndicator } from "./compact-header.js";

let stop;
afterEach(() => { stop?.(); document.body.replaceChildren(); delete document.body.dataset.activePlugin; });
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
it("shows only the current page controls, including late mounts and removals", async () => {
  document.body.innerHTML = '<div id="page-header-actions"><div data-page-header-owner="browser"></div><div data-page-header-owner="notes"></div></div>';
  document.body.dataset.activePlugin = "browser"; stop = setupCompactHeader();
  const slot = document.querySelector('#page-header-actions');
  expect(slot.children[0].hidden).toBe(false); expect(slot.children[1].hidden).toBe(true);
  document.body.dataset.activePlugin = "notes"; await settle();
  expect(slot.children[0].hidden).toBe(true); expect(slot.children[1].hidden).toBe(false);
  slot.children[1].remove(); await settle(); expect(slot.hidden).toBe(true);
});
it("reveals partially clipped header actions in both directions and stops on teardown", () => {
  document.body.dataset.activePlugin = "notes";
  document.body.innerHTML = '<div id="page-header-actions"><div data-page-header-owner="notes"><fieldset><button>More</button></fieldset></div></div>';
  const row = document.querySelector("fieldset");
  const action = row.querySelector("button");
  row.style.overflowX = "auto";
  Object.defineProperties(row, { clientWidth: { value: 200 }, scrollWidth: { value: 226 } });
  row.getBoundingClientRect = () => ({ left: 10, right: 210 });
  action.getBoundingClientRect = () => ({ left: 208, right: 236 });
  stop = setupCompactHeader();
  action.focus();
  expect(row.scrollLeft).toBe(26);
  const refocus = () => { action.blur(); action.focus(); };
  action.getBoundingClientRect = () => ({ left: 22, right: 50 });
  refocus();
  expect(row.scrollLeft).toBe(26);
  action.getBoundingClientRect = () => ({ left: -16, right: 12 });
  refocus();
  expect(row.scrollLeft).toBe(0);
  stop();
  row.scrollLeft = 26;
  refocus();
  expect(row.scrollLeft).toBe(26);
});

it("keeps a named connection status while changing its icon", async () => {
  document.body.innerHTML = '<div class="status"><span id="status-indicator" class="disconnected"></span><span id="status-text">Disconnected</span></div>';
  stop = setupCompactHeader(); const icon = document.querySelector('#status-indicator');
  expect(icon.dataset.icon).toBe('disconnected'); expect(icon.parentElement.getAttribute('aria-label')).toBeTruthy();
  icon.className = 'connected'; document.querySelector('#status-text').textContent = 'Connected'; await settle();
  expect(icon.dataset.icon).toBe('connected'); expect(icon.querySelector('svg')).toBeTruthy();
  expect(icon.parentElement.tabIndex).toBe(0);
  for (const [label, state] of [
    ["Loading…", "waiting"], ["Connected", "connected"], ["Connecting...", "waiting"],
    ["Working…", "waiting"], ["Disconnected", "disconnected"], ["Connected", "connected"],
  ]) {
    document.querySelector("#status-text").textContent = label;
    updateConnectionIndicator(icon, label);
    await settle();
    expect(icon.dataset.icon).toBe(state);
    expect(icon.classList.contains("streaming")).toBe(label === "Working…");
    expect(icon.parentElement.getAttribute("aria-label")).toBe(icon.parentElement.title);
    expect(icon.parentElement.title).toBeTruthy();
  }
});
