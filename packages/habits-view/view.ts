import { type HabitsViewBridge, setupHabitsPluginView } from "../../frontend/src/features/habits";
import { setLocale, t } from "./i18n";

type Context = { sceneId: string; locale: string; theme: string };
type Bridge = HabitsViewBridge & {
  ready(): Promise<Context>;
  ui: { showInformation(message: string): Promise<unknown> };
};

declare global {
  interface Window {
    zicode: Bridge;
  }
}

function confirmDelete(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    const text = document.createElement("p");
    text.textContent = message;
    const actions = document.createElement("div");
    actions.className = "habits-confirm-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ui-button";
    cancel.textContent = t("Cancel");
    const approve = document.createElement("button");
    approve.type = "button";
    approve.className = "ui-button ui-button--primary";
    approve.textContent = t("Delete");
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      resolve(value);
    };
    cancel.addEventListener("click", () => finish(false));
    approve.addEventListener("click", () => finish(true));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      finish(false);
    });
    actions.append(cancel, approve);
    dialog.append(text, actions);
    document.body.append(dialog);
    dialog.showModal();
    cancel.focus();
  });
}

async function main() {
  const context = await window.zicode.ready();
  setLocale(context.locale || "en");
  document.documentElement.lang = context.locale || "en";
  document.documentElement.dataset.theme = context.theme || "system";
  const app = setupHabitsPluginView({
    bridge: window.zicode,
    getTarget: () => ({ sceneId: context.sceneId, workspaceId: "" }),
    notify: (message) => {
      void window.zicode.ui.showInformation(message).catch(() => {});
    },
    confirmDelete,
    guideStorage: null,
  });
  const target = document.getElementById("habits-root");
  if (!target) throw new Error("Missing Habits view root");
  app.renderContent(target);
  window.addEventListener("pagehide", () => app.destroy(), { once: true });
}
void main().catch(() => {
  const target = document.getElementById("habits-root");
  if (target) {
    target.textContent = t("Could not load this plugin’s tools. Open Tool Center to try again.");
    target.setAttribute("role", "alert");
  }
});
