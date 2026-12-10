import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { createIdPhotoApp } from "./IdPhotoApp";
import { type HistoryPreview, IdPhotoHistory } from "./IdPhotoHistory";

const first = "idphoto-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
const second = "idphoto-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png";
const scope = { sceneId: "programming", workspaceId: "workspace-a" };

beforeEach(() => setLocale("en"));
afterEach(cleanup);

it("loads saved layouts from the existing app and downloads only the selected output", async () => {
  const fetch = vi.fn(async (url: RequestInfo | URL) => {
    const parsed = new URL(String(url));
    if (parsed.searchParams.has("fileName")) return Response.json({ fileName: second, png: "BBBB" });
    return Response.json({
      items: [{ fileName: second, modifiedAt: "2026-12-09T01:00:00Z" }, { fileName: first, modifiedAt: null }],
      hasMore: false,
    });
  });
  const root = document.createElement("div");
  document.body.append(root);
  const app = createIdPhotoApp({
    gateway: { layout: vi.fn() },
    history: { fetch },
    getTarget: () => scope,
    notify: vi.fn(),
  });
  try {
    await act(async () => app.renderContent(root));
    fireEvent.click(screen.getByRole("button", { name: "Saved layouts" }));
    const later = await screen.findByRole("button", { name: new RegExp(second) });
    const earlier = screen.getByRole("button", { name: first });
    expect(later.compareDocumentPosition(earlier)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(String(fetch.mock.calls[0][0])).toContain("/v2/idphoto/history?sceneId=programming&workspaceId=workspace-a&offset=0");
    fireEvent.click(later);
    const preview = await screen.findByRole("img", { name: "Saved layout preview" });
    expect(preview.getAttribute("src")).toBe("data:image/png;base64,BBBB");
    const link = screen.getByRole("link", { name: "Download PNG" });
    expect(link.getAttribute("href")).toBe("/v2/idphoto/file?workspaceId=workspace-a&file=" + second);
    expect(link.getAttribute("download")).toBe(second);
    fireEvent.click(screen.getByRole("button", { name: "Back to layout" }));
    expect(screen.queryByRole("img", { name: "Saved layout preview" })).toBeNull();
  } finally {
    await act(async () => app.destroy());
    root.remove();
  }
});

it("ignores an earlier PNG preview after selecting another saved layout", async () => {
  let resolveFirst: ((value: HistoryPreview) => void) | undefined;
  const gateway = {
    list: vi.fn(async () => ({ items: [{ fileName: first, modifiedAt: null }, { fileName: second, modifiedAt: null }], hasMore: false })),
    preview: vi.fn((fileName: string) => fileName === first
      ? new Promise<HistoryPreview>(resolve => { resolveFirst = resolve; })
      : Promise.resolve({ fileName: second, png: "BBBB" })),
  };
  render(<IdPhotoHistory gateway={gateway} />);
  fireEvent.click(await screen.findByRole("button", { name: first }));
  await waitFor(() => expect(resolveFirst).toBeDefined());
  fireEvent.click(screen.getByRole("button", { name: second }));
  expect((await screen.findByRole("img", { name: "Saved layout preview" })).getAttribute("src")).toBe("data:image/png;base64,BBBB");
  await act(async () => resolveFirst?.({ fileName: first, png: "AAAA" }));
  expect(screen.getByRole("img", { name: "Saved layout preview" }).getAttribute("src")).toBe("data:image/png;base64,BBBB");
});

it("keeps the saved-layout entry out of clients without a desktop history transport", async () => {
  const root = document.createElement("div");
  document.body.append(root);
  const app = createIdPhotoApp({
    gateway: { layout: vi.fn() },
    getTarget: () => scope,
    notify: vi.fn(),
  });
  try {
    await act(async () => app.renderContent(root));
    expect(screen.getByRole("heading", { name: "ID Photo Layout" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Saved layouts" })).toBeNull();
  } finally {
    await act(async () => app.destroy());
    root.remove();
  }
});
