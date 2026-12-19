import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { Mail, type Invoke } from "./index";

const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
const image = { cid: "fixture@example.test", src: gif };

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each([["gmail", false], ["alibaba", false], ["gmail", true], ["alibaba", true]])(
  "fills the %s cache and reads Chinese text with inline images offline (legacy body: %s)", async (provider, legacy) => {
  setLocale("en");
  const nav = document.body.appendChild(document.createElement("aside"));
  const gmail = provider === "gmail";
  const summary = { id: "30", uid: 30, from: "Sender", sender: "Sender", subject: "Fixture mail", date: "Today", unread: true };
  let cached = false;
  const body = { ...summary, summary, plainText: "离线正文", text: "离线正文", inlineImages: [image],
    html: '<p>离线正文</p><img src="cid:fixture@example.test" alt="示例图片"><img src="https://tracker.invalid/blocked" alt="Blocked tracker">' };
  const list = gmail ? { items: [summary], nextCursor: null } : { uidValidity: 7, messages: [summary], next: null };
  const local = vi.fn(async (request: Record<string, unknown>) => request.kind === "accounts"
    ? [{ id: "fixture", provider, address: "fixture@example.test" }] : []);
  const transport = vi.fn(async (request: Record<string, unknown>) => {
    switch (request.kind) {
      case "status": return { connected: true, read: true };
      case "credentialStatus": return { enabled: true, configured: true };
      case "cachedLabels": case "cachedFolders": return [];
      case "cachedPage": case "sync": case "list": return list;
      case "cachedBody":
        if (cached) return body;
        if (legacy) return { ...body, inlineImages: undefined };
        if (gmail) return null;
        throw Error("mail_cache_empty");
      case "read":
        cached = true;
        return body;
      default: throw Error("Unexpected mailbox request");
    }
  });
  const view = <Mail invoke={local as Invoke} navigationTarget={nav}
    gmailTransport={transport as Invoke} transport={transport as Invoke}/>;
  const first = render(view);
  try {
    const row = await first.findByRole("button", { name: /Fixture mail/ });
    await waitFor(() => expect(row.matches(":disabled")).toBe(false));
    fireEvent.click(row);
    const reader = await first.findByRole("region", { name: "Reading pane" });
    expect(await within(reader).findByText("离线正文")).toBeTruthy();
    expect(within(reader).getByRole("img", { name: "示例图片" }).getAttribute("src")).toBe(gif);
    expect(within(reader).queryByRole("img", { name: "Blocked tracker" })).toBeNull();
    expect(within(reader).getByRole("button", { name: "Show for this account" })).toBeTruthy();
    expect(within(reader).getByRole("button", { name: "Block for this account" })).toBeTruthy();
    expect(local.mock.calls.some(([r]) => r.kind === "fetchRemoteImagesOnce")).toBe(false);
    fireEvent.click(within(reader).getByRole("button", { name: "Only this message" }));
    await waitFor(() => expect(local).toHaveBeenCalledWith({
      kind: "fetchRemoteImagesOnce", account: "fixture", urls: ["https://tracker.invalid/blocked"],
    }));
    expect(local.mock.calls.some(([r]) => r.kind === "setRemoteImages")).toBe(false);
    expect(transport.mock.calls.filter(([r]) => r.kind === "read")).toHaveLength(1);
    expect(local.mock.calls.some(([r]) => r.kind === "fetchRemoteImages")).toBe(false);
    first.unmount();

    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const next = render(view);
    fireEvent.click(await next.findByRole("button", { name: /Fixture mail/ }));
    expect(await next.findByText("离线正文")).toBeTruthy();
    expect(next.getByRole("img", { name: "示例图片" })).toBeTruthy();
    expect(next.getByRole("button", { name: "Only this message" })).toBeTruthy();
    expect(transport.mock.calls.filter(([r]) => r.kind === "read")).toHaveLength(1);
    next.unmount();
  } finally {
    first.unmount();
    nav.remove();
  }
});

it("saves the image preference only for the chosen account and respects existing explicit blocks", async () => {
  setLocale("en");
  const accounts = [
    { id: "gmail", address: "first@example.test", provider: "gmail", remoteImages: false },
    { id: "alibaba", address: "second@example.test", provider: "alibaba", remoteImages: false },
  ];
  const local = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "accounts") return accounts.map(row => ({ ...row }));
    if (request.kind === "setRemoteImages") {
      const target = accounts.find(row => row.id === request.account);
      if (!target) throw Error("Unexpected mailbox");
      target.remoteImages = request.enabled === true;
      return { remoteImages: target.remoteImages };
    }
    return [];
  });
  const view = render(<Mail invoke={local as Invoke} />);
  fireEvent.click(await view.findByRole("button", { name: "Settings" }));
  fireEvent.click(view.getByRole("button", { name: "Manage mail accounts" }));
  const settings = screen.getAllByText("Account preferences");
  for (const disclosure of settings) if (disclosure.parentElement instanceof HTMLDetailsElement) disclosure.parentElement.open = true;
  const [gmail, alibaba] = screen.getAllByRole("checkbox", { name: "Automatically show external images" });
  expect(gmail).toHaveProperty("checked", false);
  expect(alibaba).toHaveProperty("checked", false);
  fireEvent.click(alibaba);
  await waitFor(() => expect(alibaba).toHaveProperty("checked", true));
  expect(gmail).toHaveProperty("checked", false);
  expect(local).toHaveBeenCalledWith({ kind: "setRemoteImages", account: "alibaba", enabled: true });
  fireEvent.click(alibaba);
  await waitFor(() => expect(alibaba).toHaveProperty("checked", false));
  expect(local).toHaveBeenCalledWith({ kind: "setRemoteImages", account: "alibaba", enabled: false });
});
