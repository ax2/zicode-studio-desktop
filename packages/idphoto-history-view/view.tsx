import { createRoot } from "react-dom/client";
import { IdPhotoHistory, type HistoryPage, type HistoryPreview } from "../../frontend/src/features/idphoto/IdPhotoHistory";
import { getLocale, setLocale, t } from "./i18n";

type Bridge = {
  ready(): Promise<{ locale: string; theme: string }>;
  capabilities: { invoke(id: string, input: Record<string, string | number>): Promise<unknown> };
};

async function start(container: HTMLElement, bridge: Bridge) {
  const context = await bridge.ready();
  setLocale(context.locale || "en");
  document.documentElement.lang = getLocale();
  document.documentElement.dataset.theme = context.theme || "system";
  const root = createRoot(container);
  const gateway = {
    list: async (offset: number) => await bridge.capabilities.invoke("idphoto.history.list", { offset }) as HistoryPage,
    preview: async (fileName: string) => await bridge.capabilities.invoke("idphoto.history.preview", { fileName }) as HistoryPreview,
  };
  root.render(<IdPhotoHistory gateway={gateway} />);
  window.addEventListener("pagehide", () => root.unmount(), { once: true });
}

const target = document.getElementById("idphoto-history");
if (target) {
  const bridge = (window as Window & { zicode: Bridge }).zicode;
  void start(target, bridge).catch(() => {
    target.textContent = t("Could not read saved layouts.");
    target.setAttribute("role", "alert");
  });
}
