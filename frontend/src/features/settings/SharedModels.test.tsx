import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { ConfigTab } from "./ConfigTab";
import { createConfigStore } from "./configStore";

afterEach(cleanup);

const longName = "A".repeat(64);
const saved = [
  { provider: "alpha", modelId: "shared", alias: "Writer", kind: "text", primary: true },
  { provider: "beta", modelId: "shared", alias: longName, kind: "text", primary: false },
];

async function openSettings() {
  const call = vi.fn(async (_op: string, _params?: unknown) => ({
    ok: true,
    data: {
      bindings: {},
      directory: { entries: saved, revision: "original" },
      revision: "revision",
      models: [{ provider: "beta", modelId: "shared", name: "Beta" }],
    },
  }));
  const store = createConfigStore({ configGateway: { standaloneModels: true, call } });
  await store.getState().loadRoutes();
  render(<ConfigTab store={store} />);
  return call;
}

it("keeps each alias, availability and removal action associated even for matching model IDs", async () => {
  const call = await openSettings();
  const first = within(screen.getByRole("group", { name: "Writer ★" }));
  expect(first.getByText(/alpha \/ shared/).textContent).toContain(t("Unavailable"));
  const second = within(screen.getByRole("group", { name: longName }));
  expect(second.getByText("beta / shared")).toBeTruthy();
  fireEvent.click(second.getByRole("button", { name: t("Remove alias") + " " + longName }));
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "save_studio_model",
      { module: "studio", directory: { revision: "original", entries: [saved[0]] } },
      expect.anything(),
    ),
  );
});

it("edits a full-length alias without allowing a duplicate name to be saved", async () => {
  const call = await openSettings();
  fireEvent.click(screen.getByRole("button", { name: longName }));
  const field = screen.getByRole("textbox", { name: t("Model alias") }) as HTMLInputElement;
  expect(field.value).toBe(longName);
  fireEvent.change(field, { target: { value: " WRITER " } });
  expect(screen.getByRole("alert").textContent).toBe(t("Choose a unique alias"));
  expect(
    (screen.getByRole("button", { name: t("Save alias") }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(call.mock.calls.every(([op]) => op === "list_studio_models")).toBe(true);
});
