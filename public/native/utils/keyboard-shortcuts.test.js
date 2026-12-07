import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupAppKeyboardShortcuts } from "./keyboard-shortcuts.js";

describe("app keyboard shortcuts", () => {
  let dom;
  let input;

  beforeEach(() => {
    dom = new JSDOM(`
      <div id="settings-panel" class="hidden"></div>
      <div id="model-dropdown-menu" class="hidden"></div>
      <textarea id="message-input"></textarea>
      <button id="other-button"></button>
    `);
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    input = document.getElementById("message-input");
  });

  afterEach(() => {
    dom.window.close();
    delete globalThis.window;
    delete globalThis.document;
    delete globalThis.KeyboardEvent;
  });

  it("focuses the composer with / when focus is outside editable controls", () => {
    document.getElementById("other-button").focus();
    setupAppKeyboardShortcuts({ input, abort: vi.fn(), isWorking: () => false });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", cancelable: true }));

    expect(document.activeElement).toBe(input);
  });

  it("does not steal / from editable controls", () => {
    const abort = vi.fn();
    input.focus();
    setupAppKeyboardShortcuts({ input, abort, isWorking: () => false });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "/", cancelable: true }));

    expect(document.activeElement).toBe(input);
    expect(abort).not.toHaveBeenCalled();
  });

  it("aborts the running agent with Escape", () => {
    const abort = vi.fn();
    setupAppKeyboardShortcuts({ input, abort, isWorking: () => true });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));

    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("does not abort Escape when an overlay owns the key", () => {
    document.getElementById("settings-panel").classList.remove("hidden");
    const abort = vi.fn();
    setupAppKeyboardShortcuts({ input, abort, isWorking: () => true });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));

    expect(abort).not.toHaveBeenCalled();
  });


  it("does not abort after another handler consumes Escape and closes the overlay", () => {
    const palette = document.createElement("div");
    palette.id = "command-palette";
    document.body.append(palette);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !palette.classList.contains("hidden")) {
        event.preventDefault();
        palette.classList.add("hidden");
      }
    });
    const abort = vi.fn();
    setupAppKeyboardShortcuts({ input, abort, isWorking: () => true });
    const pressEscape = () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));

    pressEscape();
    expect(palette.classList.contains("hidden")).toBe(true);
    expect(abort).not.toHaveBeenCalled();

    pressEscape();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("opens the command palette with Ctrl+Shift+P but not bare Ctrl+K", () => {
    const openCommandPalette = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      openCommandPalette,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "k", ctrlKey: true, cancelable: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, cancelable: true }),
    );

    expect(openCommandPalette).toHaveBeenCalledTimes(1);
  });

  it("opens the palette via Ctrl+Shift+P even while the composer textarea is focused", () => {
    const openCommandPalette = vi.fn();
    input.focus();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      openCommandPalette,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, cancelable: true }),
    );

    expect(openCommandPalette).toHaveBeenCalledTimes(1);
  });

  it("opens the model dropdown with Ctrl+M and cycles thinking with Ctrl+T", () => {
    const openModelDropdown = vi.fn();
    const cycleThinking = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      openModelDropdown,
      cycleThinking,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "m", ctrlKey: true, cancelable: true }),
    );
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "t", ctrlKey: true, cancelable: true }),
    );

    expect(openModelDropdown).toHaveBeenCalledTimes(1);
    expect(cycleThinking).toHaveBeenCalledTimes(1);
  });

  it("starts a new session with Ctrl+Shift+N", () => {
    const newSession = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      newSession,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "N", ctrlKey: true, shiftKey: true, cancelable: true }),
    );

    expect(newSession).toHaveBeenCalledTimes(1);
  });

  it("opens the workspace switcher with Ctrl+Shift+O", () => {
    const switchWorkspace = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      switchWorkspace,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "O", ctrlKey: true, shiftKey: true, cancelable: true }),
    );

    expect(switchWorkspace).toHaveBeenCalledTimes(1);
  });

  it("opens settings with Ctrl+,", () => {
    const openSettings = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      openSettings,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: ",", ctrlKey: true, cancelable: true }),
    );

    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it("toggles the file panel with Ctrl+Shift+F", () => {
    const toggleFiles = vi.fn();
    setupAppKeyboardShortcuts({
      input,
      abort: vi.fn(),
      isWorking: () => false,
      toggleFiles,
    });

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F", ctrlKey: true, shiftKey: true, cancelable: true }),
    );

    expect(toggleFiles).toHaveBeenCalledTimes(1);
  });
  it.each([{ isComposing: true }, { keyCode: 229 }])("leaves Escape to the IME without aborting an active conversation (%o)", (composition) => {
    const abort = vi.fn();
    setupAppKeyboardShortcuts({ input, abort, isWorking: () => true });
    input.focus();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...composition });
    input.dispatchEvent(event);
    expect(abort).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(abort).toHaveBeenCalledOnce();
  });

  it("does not open the command palette while IME composition owns the keystroke", () => {
    const openCommandPalette = vi.fn();
    setupAppKeyboardShortcuts({ input, abort: vi.fn(), isWorking: () => false, openCommandPalette });
    input.focus();
    const event = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, isComposing: true, bubbles: true, cancelable: true });
    input.dispatchEvent(event);
    expect(openCommandPalette).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
