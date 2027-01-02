import { t } from "../../i18n.js";
import { resourceViewTarget } from "./plugin-view-resource.js";

export function createToolApplicationOpener({
  getTarget,
  getRevision,
  registry,
  activate,
  isActive,
  applicationViews,
  pluginViewHost,
  toolAccessStore,
  notify,
}) {
  const owner = resourceViewTarget(getTarget());
  const revision = getRevision();
  return async (pluginId, capabilityId, version, entry) => {
    try {
      const current = () => {
        const plugin = registry.get(pluginId);
        if (
          resourceViewTarget(getTarget()) !== owner ||
          getRevision() !== revision ||
          !plugin?.enabled ||
          plugin.version !== version
        )
          return null;
        return plugin;
      };
      const changed = () => notify(t("Tool changed. Reload its details before retrying."));
      const applicationId = `${pluginId}:open`;
      if (!current() || entry?.disabled || entry?.id !== applicationId) return changed();
      if (!(await activate(pluginId, { showNavigation: false })) || !isActive(pluginId)) return;
      const plugin = current();
      if (!plugin) return changed();

      let recorded = false;
      const onOpened = () => {
        const target = getTarget();
        if (
          recorded ||
          !toolAccessStore ||
          !target?.workspaceId ||
          !isActive(pluginId) ||
          !current()
        )
          return;
        recorded = true;
        // Opening the application is distinct from executing the manual tool.
        const scope = { sceneId: target.sceneId ?? "programming", workspaceId: target.workspaceId };
        void toolAccessStore
          .mutate(scope, { kind: "recentRecord", id: applicationId })
          .catch(() => notify(t("Tool history could not be loaded or saved.")));
      };

      const app = plugin.origin === "builtIn" ? applicationViews.get(pluginId) : null;
      if (!app?.focusTool) {
        pluginViewHost?.openTool?.(plugin, capabilityId, onOpened);
        return;
      }
      if (!plugin.capabilities?.some((capability) => capability.id === capabilityId))
        return changed();
      if (app.focusTool(capabilityId) === true) onOpened();
      else notify(t("The application did not confirm the requested tool location."));
    } catch {
      notify(t("Could not open this application. Try again."));
    }
  };
}
