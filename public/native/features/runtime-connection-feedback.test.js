import { describe, expect, it, vi } from "vitest";
import { t } from "../../i18n.js";
import { setupConfigGatewayConnectionListener } from "../transport/config-gateway-readiness.js";
import {
  createRuntimeConnectionFeedback,
  isRuntimeProcessClosedError,
} from "./runtime-connection-feedback.js";

describe("runtime connection feedback", () => {
  it("renders the runtime recovery hint only for a closed Pi process", () => {
    const renderError = vi.fn();
    const notify = vi.fn();
    const setStatus = vi.fn();
    const feedback = createRuntimeConnectionFeedback({ renderError, notify, setStatus });

    expect(isRuntimeProcessClosedError(new Error("ProcessClosed"))).toBe(true);
    expect(isRuntimeProcessClosedError("Pi process is closed")).toBe(true);
    expect(isRuntimeProcessClosedError("request failed")).toBe(false);

    feedback.showError(new Error("ProcessClosed"));
    feedback.showError(new Error("request failed"));

    expect(renderError.mock.calls).toEqual([
      [t("Pi runtime is disconnected. Try again or start a new session.")],
      [t("request failed")],
    ]);
    expect(setStatus).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("offers a new session once per disconnect until the target reconnects", () => {
    const notify = vi.fn();
    const setStatus = vi.fn();
    const startNewSession = vi.fn();
    const feedback = createRuntimeConnectionFeedback({ notify, setStatus, startNewSession });
    const eventTarget = new EventTarget();
    const adapter = { setConnectionListener: vi.fn() };
    let ready = false;

    setupConfigGatewayConnectionListener({
      adapter,
      eventTarget,
      isReady: () => ready,
      onDisconnected: feedback.markRuntimeDisconnected,
    });
    eventTarget.addEventListener(
      "picot-config-gateway-ready",
      feedback.resetRuntimeDisconnectNotice,
    );
    const [changeConnection] = adapter.setConnectionListener.mock.calls[0];

    changeConnection(false);
    changeConnection(true);
    changeConnection(false);

    expect(setStatus.mock.calls).toEqual([["Disconnected"], ["Disconnected"]]);
    expect(notify).toHaveBeenCalledExactlyOnceWith({
      title: t("Runtime disconnected"),
      message: t("Start a new session to reconnect"),
      type: "warning",
      action: { label: t("New session"), run: startNewSession },
    });
    notify.mock.calls[0][0].action.run();
    expect(startNewSession).toHaveBeenCalledOnce();

    ready = true;
    changeConnection(true);
    changeConnection(false);
    expect(notify).toHaveBeenCalledTimes(2);
  });
});
