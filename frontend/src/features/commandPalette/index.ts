import { restorePaletteFocus } from "./restoreFocus";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { isImeComposing } from "../../shared/ime";
import { CommandPaletteRoot } from "./CommandPaletteRoot";
import { manualToolError, type DirectoryItem, type ManualToolApi } from "../toolCenter/manual-tools";
import {
  type PaletteCommand,
  type PaletteCommandSource,
  resolveCommands,
} from "./commandPaletteLogic";
import { runWithRecent, type ToolAccessScope, type ToolAccessStore } from "./tool-access";

export interface CommandPaletteHandle {
  open(options?: { onRestoreFocus?: () => void }): void;
  close(options?: { restoreFocus?: boolean }): void;
}

export { manualToolError };

export function setupCommandPalette({
  button,
  palette,
  overlay,
  list,
  commands,
  accessStore,
  getScope,
  toolApi,
  getToolApi,
  onOpenTool,
  onError = console.error,
  onToolError = onError,
}: {
  button?: HTMLElement | null;
  palette?: HTMLElement | null;
  overlay?: HTMLElement | null;
  list?: HTMLElement | null;
  commands?: PaletteCommandSource;
  accessStore?: ToolAccessStore;
  getScope?: () => ToolAccessScope;
  toolApi?: ManualToolApi;
  getToolApi?: () => ManualToolApi | undefined;
  onOpenTool?: (tool: DirectoryItem, revision: string, scope: ToolAccessScope) => unknown;
  onError?: (error: unknown) => void;
  onToolError?: (error: unknown) => void;
} = {}): CommandPaletteHandle {
  if (!button || !palette || !overlay || !list) {
    return {
      open() {},
      close() {},
    };
  }

  const trigger = button;
  const panel = palette;
  const backdrop = overlay;
  const container = list;

  const root: Root = createRoot(container);
  let previousFocus: HTMLElement | null = null;
  let nativeFocusRestore: (() => void) | undefined;
  let openGeneration = 0;
  let openedScope: ToolAccessScope | undefined;
  let composingTarget: EventTarget | null = null;

  function close({ restoreFocus = true }: { restoreFocus?: boolean } = {}) {
    composingTarget = null;
    panel.classList.add("hidden");
    backdrop.classList.add("hidden");
    flushSync(() => {
      root.render(null);
    });
    const focus = previousFocus;
    const restoreNativeFocus = nativeFocusRestore;
    previousFocus = null;
    openedScope = undefined;
    nativeFocusRestore = undefined;
    if (restoreFocus) {
      restorePaletteFocus(focus, trigger);
      restoreNativeFocus?.();
    }
  }

  function runCommand(command: PaletteCommand, scope?: ToolAccessScope) {
    close({ restoreFocus: false });
    void runWithRecent(command, accessStore, scope).catch(onError);
  }

  function open({ onRestoreFocus }: { onRestoreFocus?: () => void } = {}) {
    if (!panel.classList.contains("hidden")) return;
    composingTarget = null;
    nativeFocusRestore = onRestoreFocus;
    const activeToolApi = getToolApi?.() ?? toolApi;
    const scope = getScope?.();
    const fixedScope = scope ? { sceneId: scope.sceneId, workspaceId: scope.workspaceId } : undefined;
    openedScope = fixedScope;
    const active = document.activeElement;
    previousFocus =
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement
        ? active
        : null;
    panel.classList.remove("hidden");
    backdrop.classList.remove("hidden");
    flushSync(() => {
      root.render(
        createElement(CommandPaletteRoot, {
          key: ++openGeneration,
          commands: resolveCommands(commands ?? []),
          accessStore,
          scope: fixedScope,
          tools: activeToolApi && onOpenTool && fixedScope ? {
            api: activeToolApi, scope: fixedScope,
            onOpen: (tool: DirectoryItem, revision: string) => {
              close({ restoreFocus: false });
              void Promise.resolve().then(() => onOpenTool(tool, revision, fixedScope)).catch(onToolError);
            },
          } : undefined,
          onRun: (command: PaletteCommand) => runCommand(command, fixedScope),
        }),
      );
    });
    (container.querySelector(".command-palette-search") as HTMLElement | null)?.focus();
  }

  trigger.addEventListener("click", () => open());
  backdrop.addEventListener("click", () => close());
  window.addEventListener("zicode:tool-target-changed", () => {
    if (panel.classList.contains("hidden")) return;
    const current = getScope?.();
    if (openedScope?.sceneId !== current?.sceneId || openedScope?.workspaceId !== current?.workspaceId) {
      close({ restoreFocus: false });
    }
  });

  panel.addEventListener("compositionstart", (event) => {
    if (!panel.classList.contains("hidden")) composingTarget = event.target;
  });
  function clearComposition(event: Event) {
    if (event.target === composingTarget) composingTarget = null;
  }
  panel.addEventListener("compositionend", clearComposition);
  panel.addEventListener("focusout", clearComposition);

  document.addEventListener("keydown", (event) => {
    if (panel.classList.contains("hidden")) return;
    if (event.key === "Escape") {
      const isComposingTarget = composingTarget !== null && event.target === composingTarget;
      if (isImeComposing(event, isComposingTarget)) return;
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      ...panel.querySelectorAll(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]",
      ),
    ].filter((element) => element.getAttribute("tabindex") !== "-1");
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (
      event.shiftKey &&
      (document.activeElement === first ||
        !panel.contains(document.activeElement))
    ) {
      event.preventDefault();
      (last as HTMLElement).focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      (first as HTMLElement).focus();
    }
  });

  return { open, close };
}
