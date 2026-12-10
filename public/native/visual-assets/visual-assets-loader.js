import { setupLazyBuiltinContent } from "../plugins/lazy-builtin-content.js";

export function setupVisualAssetsApp({
  invoke,
  getTarget,
  load = () => import("../react/visual-assets.js"),
}) {
  return setupLazyBuiltinContent({
    load,
    setup: (module) => module.setupVisualAssetsApp({ invoke, getTarget }),
    loadingText: "Loading visual assets…",
    failureText: "Could not load visual assets.",
  });
}
