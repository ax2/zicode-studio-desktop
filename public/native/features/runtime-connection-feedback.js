import { t } from "../../i18n.js";

export function isRuntimeProcessClosedError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /ProcessClosed|process\s+(is\s+)?closed/i.test(message);
}

export function createRuntimeConnectionFeedback({
  renderError,
  notify,
  setStatus,
  startNewSession,
}) {
  let notified = false;

  function showError(error) {
    // Connection callbacks own the status. An ordinary error does not mean the
    // WebSocket closed.
    const message = isRuntimeProcessClosedError(error)
      ? t("Pi runtime is disconnected. Try again or start a new session.")
      : t(error?.message || String(error));
    renderError(message);
  }

  function markRuntimeDisconnected() {
    setStatus("Disconnected");
    if (notified) return;
    notified = true;
    notify({
      title: t("Runtime disconnected"),
      message: t("Start a new session to reconnect"),
      type: "warning",
      action: {
        label: t("New session"),
        run: startNewSession,
      },
    });
  }

  function resetRuntimeDisconnectNotice() {
    notified = false;
  }

  return { showError, markRuntimeDisconnected, resetRuntimeDisconnectNotice };
}
