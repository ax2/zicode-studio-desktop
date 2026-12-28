import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { DevelopmentData } from "./DevelopmentData";
import { windowsChannel } from "./updaterStore";

afterEach(cleanup);

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing element: ${selector}`);
  return element;
}

it("changes only the next Dev launch after consent, and can switch back", async () => {
  const marker = document.createElement("meta");
  marker.name = "studio-release-channel";
  marker.content = "development";
  document.head.append(marker);
  const calls: unknown[] = [];
  let cancel = true;
  let next = "separate";
  const invoke = vi.fn(async (op, args) => {
    if (op !== "desktop_development_data") return null;
    calls.push(args);
    if (args.select && !cancel) next = args.select;
    return { current: "separate", next };
  });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    render(<DevelopmentData />);
    const id = "#studio-dev-source";
    await waitFor(() => expect(document.querySelector(id)).toBeTruthy());
    const select = required<HTMLSelectElement>(id);
    expect(select.value).toBe("separate");
    fireEvent.change(select, { target: { value: "daily" } });
    await waitFor(() => expect(select.disabled).toBe(false));
    expect(select.value).toBe("separate");
    cancel = false;
    fireEvent.change(select, { target: { value: "daily" } });
    await waitFor(() => expect(select.value).toBe("daily"));
    expect(calls.at(-1)).toEqual({ select: "daily", expected: "separate" });
    expect(required("#studio-dev-source-info").textContent)
      .toContain(t("Saved. Fully quit both versions, including the tray, and reopen Studio Dev. Both sets of data are kept."));
    fireEvent.change(select, { target: { value: "separate" } });
    await waitFor(() => expect(select.value).toBe("separate"));
    expect(calls.at(-1)).toEqual({ select: "separate", expected: "daily" });
    expect(windowsChannel()).toBe("development");
  } finally {
    marker.remove();
    vi.unstubAllGlobals();
  }
});

it("reloads the actual Dev preference after a conflicting change without writing again", async () => {
  const marker = document.createElement("meta");
  marker.name = "studio-release-channel";
  marker.content = "development";
  document.head.append(marker);
  let writes = 0;
  const invoke = vi.fn(async (op, args) => {
    if (op !== "desktop_development_data") return null;
    if (args.select) {
      writes++;
      throw new Error("Preference changed in another window");
    }
    return { current: "daily", next: writes ? "separate" : "daily" };
  });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  try {
    const view = render(<DevelopmentData />);
    const source = () => required<HTMLSelectElement>("#studio-dev-source");
    await waitFor(() => expect(source().value).toBe("daily"));
    fireEvent.change(source(), { target: { value: "separate" } });
    const error = await view.findByText(t("Could not verify the data preference. Refresh before switching."));
    const row = error.parentElement;
    if (!row) throw new Error("Missing retry row");
    fireEvent.click(within(row).getByText(t("Retry")));
    await waitFor(() => expect(source().value).toBe("separate"));
    expect(required("#studio-dev-source-info").textContent)
      .toContain(t("Now using daily data. Changes to chats, settings and models affect both versions."));
    expect(writes).toBe(1);
  } finally {
    marker.remove();
    vi.unstubAllGlobals();
  }
});
