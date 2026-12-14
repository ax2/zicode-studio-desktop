import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { FileAssociationSettings, type AssociationInvoke } from "./FileAssociationSettings";

afterEach(cleanup);

it("registers per file group without changing the default app or the separate context menu", async () => {
  const invoke = vi.fn<AssociationInvoke>(async (command, params) =>
    command === "desktop_file_association"
      ? { supported: true, state: params?.enabled ? "enabled" : "disabled" }
      : undefined,
  );
  const view = render(<FileAssociationSettings invoke={invoke} />);
  const association = await view.findByRole("switch", {
    name: `${t("PDF documents")} · ${t("Default app candidate")}`,
  });
  const menu = view.getByRole("switch", {
    name: `${t("PDF documents")} · ${t("Explorer menu")}`,
  });
  expect(invoke.mock.calls).toHaveLength(8);
  expect(invoke.mock.calls.every(([, params]) => params?.enabled === undefined)).toBe(true);

  fireEvent.click(association);
  await waitFor(() => expect(association.getAttribute("aria-checked")).toBe("true"));
  expect(menu.getAttribute("aria-checked")).toBe("false");
  expect(invoke).toHaveBeenLastCalledWith("desktop_file_association", {
    group: "pdf", surface: "association", enabled: true,
  });

  fireEvent.click(view.getByRole("button", { name: t("Open Windows default apps") }));
  expect(invoke).toHaveBeenLastCalledWith("desktop_open_default_apps");
});

it("hides the section when Windows integration is unavailable", async () => {
  const invoke = vi.fn<AssociationInvoke>().mockResolvedValue({ supported: false, reason: "isolated-profile" });
  const view = render(<FileAssociationSettings invoke={invoke} />);
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(8));
  expect(view.queryByRole("switch")).toBeNull();
});
