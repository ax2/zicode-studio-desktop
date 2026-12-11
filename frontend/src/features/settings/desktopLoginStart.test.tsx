import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { DesktopIntegrationSettings } from "./DesktopIntegrationSettings";

afterEach(cleanup);

function settings(initial: "off" | "on" | "windowsDisabled" | "conflict") {
  let state = initial;
  const invoke = vi.fn(async (command: string, { action }: { action: string }) => {
    if (command === "desktop_explorer_menu") return { supported: false, reason: "windows-only" };
    expect(command).toBe("desktop_login_start");
    if (action === "enable") state = "on";
    if (action === "disable") state = "off";
    return state;
  });
  const view = render(<DesktopIntegrationSettings invoke={invoke} />);
  const login = () =>
    view.getByRole("switch", { name: t("Open Studio when I sign in to Windows") });
  const actions = () =>
    invoke.mock.calls
      .filter(([command]) => command === "desktop_login_start")
      .map(([, values]) => values.action);
  return {
    view,
    login,
    actions,
    setWindowsState: (value: typeof initial) => {
      state = value;
    },
  };
}

it("reads the device state and changes it only through the user's switch", async () => {
  const { login, actions } = settings("off");
  await waitFor(() => expect(login().getAttribute("aria-checked")).toBe("false"));
  expect(actions()).toEqual(["status"]);
  fireEvent.click(login());
  await waitFor(() => expect(login().getAttribute("aria-checked")).toBe("true"));
  fireEvent.click(login());
  await waitFor(() => expect(login().getAttribute("aria-checked")).toBe("false"));
  expect(actions()).toEqual(["status", "enable", "disable"]);
});

it("shows Windows disapproval on focus and allows removal without overriding it", async () => {
  const { view, login, actions, setWindowsState } = settings("on");
  await waitFor(() => expect(login().getAttribute("aria-checked")).toBe("true"));
  setWindowsState("windowsDisabled");
  fireEvent.focus(window);
  const remove = await view.findByRole("button", { name: t("Remove Studio startup entry") });
  expect(login()).toHaveProperty("disabled", true);
  expect(login().getAttribute("aria-checked")).toBe("false");
  expect(actions()).toEqual(["status", "status"]);
  fireEvent.click(remove);
  await waitFor(() => expect(login()).toHaveProperty("disabled", false));
  expect(actions()).toEqual(["status", "status", "disable"]);
});

it("leaves a foreign startup entry unchanged", async () => {
  const { login, actions } = settings("conflict");
  await waitFor(() => expect(login()).toHaveProperty("disabled", true));
  fireEvent.click(login());
  expect(actions()).toEqual(["status"]);
});
