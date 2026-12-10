import { createWatchApp } from "../../frontend/src/features/watch/WatchApp";
import {
  createWatchPluginGateway,
  type WatchViewBridge,
} from "../../frontend/src/features/watch/watchPluginGateway";
import { setLocale, t } from "./i18n";

type Bridge = WatchViewBridge & {
  ready(): Promise<{ sceneId: string; locale: string; theme: string }>;
  ui: { showInformation(message: string): Promise<unknown> };
};

function createConfirmation() {
  const dialog = document.querySelector<HTMLDialogElement>("#watch-confirm");
  const message = dialog?.querySelector("p");
  const cancel = dialog?.querySelector<HTMLButtonElement>("[data-watch-cancel]");
  const approve = dialog?.querySelector<HTMLButtonElement>("[data-watch-delete]");
  if (!dialog || !message || !cancel || !approve) throw new Error("Missing confirmation dialog");

  cancel.textContent = t("Cancel");
  approve.textContent = t("Delete");
  cancel.addEventListener("click", () => dialog.close());
  approve.addEventListener("click", () => dialog.close("delete"));

  let pending = false;
  return (text: string) => {
    if (pending) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      message.textContent = text;
      dialog.returnValue = "";
      dialog.showModal();
      pending = true;
      cancel.focus();
      dialog.addEventListener(
        "close",
        () => {
          pending = false;
          resolve(dialog.returnValue === "delete");
        },
        { once: true },
      );
    });
  };
}

async function main(target: HTMLElement, bridge: Bridge) {
  const context = await bridge.ready();
  setLocale(context.locale || "en");
  document.documentElement.lang = context.locale || "en";
  document.documentElement.dataset.theme = context.theme || "system";

  const app = createWatchApp({
    gateway: createWatchPluginGateway(bridge),
    getTarget: () => ({ sceneId: context.sceneId, workspaceId: "" }),
    notify: (message) => void bridge.ui.showInformation(message).catch(() => {}),
    sandboxed: true,
    confirmDelete: createConfirmation(),
  });
  app.renderContent(target);
  window.addEventListener("pagehide", () => app.destroy(), { once: true });
}

const target = document.getElementById("watch-root");
if (target) {
  const bridge = (window as Window & { zicode: Bridge }).zicode;
  void main(target, bridge).catch(() => {
    target.textContent = t("Could not load this plugin’s tools. Open Tool Center to try again.");
    target.setAttribute("role", "alert");
  });
}
