import { t } from "../../i18n.js";

const id = "com.zicode.watch";

// Only the bundled view is trusted here. The Host still authorizes every request.
export function setupWatchLoader({
  registry,
  open,
  fetchImpl,
  getTarget,
  notify,
  load = () => import("../react/watch.js"),
}) {
  let app;
  let active = false;
  let disposed = false;
  let generation = 0;
  let pending;
  let placeholder;
  const descriptor = () => registry.get(id);
  const available = (plugin) =>
    !disposed &&
    plugin?.enabled &&
    plugin.origin === "builtIn" &&
    plugin.permissions?.["storage.plugin"] !== false;
  let network = descriptor()?.permissions?.["network.fetch"];

  function release() {
    generation++;
    active = false;
    placeholder?.remove();
    placeholder = undefined;
    app?.destroy();
    app = undefined;
  }

  const unsubscribe = registry.subscribe(() => {
    const plugin = descriptor();
    const nextNetwork = plugin?.permissions?.["network.fetch"];
    if (!available(plugin)) release();
    else if (active && app && network !== nextNetwork) void app.refresh();
    network = nextNetwork;
  });

  async function renderContent(container) {
    if (!available(descriptor())) return;
    active = true;
    const token = ++generation;
    if (app) return app.renderContent(container);
    const status = document.createElement("div");
    placeholder = status;
    status.className = "ui-card";
    status.setAttribute("role", "status");
    status.textContent = t("Loading…");
    container.replaceChildren(status);
    const current = () => token === generation && available(descriptor());
    try {
      pending ??= Promise.resolve()
        .then(load)
        .finally(() => {
          pending = undefined;
        });
      const module = await pending;
      if (!current()) return;
      app = module.setupWatchApp({
        gateway: new module.WatchHttpGateway({ fetchImpl }),
        getTarget,
        notify,
      });
      status.remove();
      placeholder = undefined;
      app.renderContent(container);
    } catch {
      if (!current()) return;
      app?.destroy();
      app = undefined;
      placeholder = status;
      status.setAttribute("role", "alert");
      status.textContent = t("Plugin view could not be loaded");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "ui-button ui-button--secondary";
      retry.textContent = t("Retry");
      retry.onclick = () => {
        if (current()) void renderContent(container);
      };
      status.append(retry);
      container.replaceChildren(status);
    }
  }

  return {
    renderContent,
    handlesCommand: (command) => command === "watch.open" && available(descriptor()),
    executeCommand: () => available(descriptor()) && open(id),
    setTarget: () => app?.setTarget(),
    deactivate() {
      active = false;
      generation++;
      placeholder?.remove();
      placeholder = undefined;
      app?.deactivate();
    },
    destroy() {
      disposed = true;
      unsubscribe();
      release();
    },
  };
}
