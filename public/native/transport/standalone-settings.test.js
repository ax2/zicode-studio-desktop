// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { shareStandaloneSettings } from "./standalone-settings.js";
import { createDesktopModelService } from "./model-service.js";

it("publishes only presentation preferences, coalesces edits and stops on unload", async () => {
  vi.useFakeTimers();
  const invoke = vi.fn(async () => {});
  const root = document.documentElement;
  try {
    const refresh = shareStandaloneSettings({ invoke, getScene: () => "writing", getLocale: () => "en" });
    const call = createDesktopModelService(async (_command, { op }) => ({ ok: op !== "remove_api_key" }));
    root.dataset.theme = "sage";
    refresh();
    window.dispatchEvent(new CustomEvent("zicode:locale-changed"));
    await call("save_studio_model", { apiKey: "PRIVATE" }, "programming");
    await call("remove_api_key", {}, "denied");
    await call("list_studio_models", {}, "reading");
    await vi.advanceTimersByTimeAsync(400);
    expect(invoke).toHaveBeenCalledTimes(2);
    for (const sceneId of ["writing", "programming"]) {
      expect(invoke).toHaveBeenCalledWith("publish_studio_settings", { sceneId, locale: "en", theme: "sage" });
    }
    root.dataset.theme = "night";
    await vi.advanceTimersByTimeAsync(400);
    expect(invoke).toHaveBeenLastCalledWith("publish_studio_settings", { sceneId: "writing", locale: "en", theme: "night" });
    refresh();
    window.dispatchEvent(new Event("pagehide"));
    window.dispatchEvent(new CustomEvent("zicode:locale-changed"));
    await vi.advanceTimersByTimeAsync(400);
    expect(invoke).toHaveBeenCalledTimes(3);
  } finally {
    window.dispatchEvent(new Event("pagehide"));
    delete root.dataset.theme;
    vi.useRealTimers();
  }
});
