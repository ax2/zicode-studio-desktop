import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { setupIdPhotoApp } from "./index";

it("only confirms the mounted layout, without picking a photo or starting a job", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const layout = vi.fn();
  const fetch = vi.fn(async () => Response.json({ items: [], hasMore: false }));
  const app = setupIdPhotoApp({
    gateway: { layout },
    history: { fetch },
    getTarget: () => ({ sceneId: "programming", workspaceId: "demo" }),
    notify: vi.fn(),
  });
  const picked = vi.fn();
  try {
    expect(app.focusTool("idphoto.layout")).toBe(false);
    await act(async () => app.renderContent(root));
    const input = root.querySelector("input[type=file]");
    if (!input) throw new Error("Missing source photo input");
    input.addEventListener("click", picked);
    expect(app.focusTool("idphoto.unknown")).toBe(false);
    expect(app.focusTool("idphoto.layout")).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: t("ID Photo Layout") }),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(picked).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("Saved layouts") }));
    });
    expect(app.focusTool("idphoto.layout")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: t("Back to layout") }));
    expect(app.focusTool("idphoto.layout")).toBe(true);
    await act(async () => app.deactivate());
    expect(app.focusTool("idphoto.layout")).toBe(false);
    expect(layout).not.toHaveBeenCalled();
    expect(picked).not.toHaveBeenCalled();
  } finally {
    await act(async () => app.destroy());
    root.remove();
  }
});
