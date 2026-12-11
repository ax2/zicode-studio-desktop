import { t } from "../../i18n.js";

// Only initialize an application when its content is first opened.
export function setupLazyBuiltinContent({
  load,
  setup,
  loadingText = "Loading…",
  failureText = "Plugin view could not be loaded",
  commandId,
  hasNavigation = false,
}) {
  let application;
  let loading;
  let activeContainer;
  let navigationContainer;
  let generation = 0;
  let destroyed = false;

  function clearContentRequest() {
    generation += 1;
    activeContainer = undefined;
    application?.deactivate?.();
  }

  function deactivate() {
    clearContentRequest();
    navigationContainer = undefined;
  }

  function renderNavigation(container) {
    if (destroyed) return;
    navigationContainer = container;
    application?.renderNavigation?.(container);
  }

  function renderContent(container) {
    if (destroyed) return;
    clearContentRequest();
    activeContainer = container;
    const request = generation;
    const isCurrent = () => !destroyed && request === generation;
    if (application) {
      application.renderContent(container);
      return;
    }
    const status = document.createElement("div");
    status.className = "ui-card";
    status.setAttribute("role", "status");
    status.textContent = t(loadingText);
    container.replaceChildren(status);
    loading ??= Promise.resolve()
      .then(load)
      .catch((error) => {
        loading = undefined;
        throw error;
      });
    loading
      .then((module) => {
        if (!isCurrent()) return;
        application ??= setup(module);
        if (navigationContainer) application.renderNavigation?.(navigationContainer);
        status.remove();
        application.renderContent(container);
      })
      .catch(() => {
        if (!isCurrent()) return;
        status.setAttribute("role", "alert");
        status.textContent = t(failureText);
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "ui-button ui-button--secondary";
        retry.textContent = t("Retry");
        retry.addEventListener("click", () => {
          if (isCurrent()) renderContent(container);
        });
        status.append(retry);
        container.replaceChildren(status);
      });
  }

  return {
    renderContent,
    ...(hasNavigation && { renderNavigation }),
    deactivate,
    handlesCommand(id) {
      return commandId !== undefined && id === commandId;
    },
    executeCommand(id, args) {
      return application?.executeCommand?.(id, args);
    },
    setTarget(target) {
      if (activeContainer) application?.setTarget?.(target);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      generation += 1;
      activeContainer = undefined;
      navigationContainer = undefined;
      application?.destroy?.();
      application = undefined;
    },
  };
}
