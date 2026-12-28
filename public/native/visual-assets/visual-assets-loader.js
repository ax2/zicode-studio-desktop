import { setupLazyBuiltinContent } from "../plugins/lazy-builtin-content.js";

export function setupVisualAssetsApp({
  invoke,
  getTarget,
  models,
  load = () => import("../react/visual-assets.js"),
}) {
  return setupLazyBuiltinContent({
    load,
    setup: (module) => module.setupVisualAssetsApp({ invoke, getTarget, models }),
    loadingText: "Loading visual assets…",
    failureText: "Could not load visual assets.",
  });
}
