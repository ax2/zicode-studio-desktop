import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { setupMailApp, type Invoke } from "./index";

const disposals: (() => void)[] = [];
afterEach(async () => {
  await act(async () => {
    for (const dispose of disposals.splice(0)) dispose();
  });
  setLocale("en");
});

async function openMail(local: Invoke, alibaba?: Invoke, gmail?: Invoke) {
  const app = setupMailApp(local, alibaba, gmail);
  const host = document.body.appendChild(document.createElement("div"));
  const close = () => { app.destroy(); host.remove(); };
  disposals.push(close);
  await act(async () => app.renderContent(host));
  return async () => {
    const index = disposals.indexOf(close);
    if (index >= 0) disposals.splice(index, 1);
    await act(async () => close());
  };
}

it.each(["gmail", "alibaba"] as const)("applies saved, restarted and restored cache-first reading to %s", async provider => {
  setLocale("en");
  const gmail = provider === "gmail";
  const messages = ["Cached online entry", "Uncached online entry"].map((subject, index) => ({
    uid: index + 1, id: String(index + 1), subject, date: "", snippet: "", from: "sender@example.test",
    sender: "sender@example.test", replyTo: "sender@example.test",
  }));
  const page = gmail ? { items: messages, nextCursor: null } : { uidValidity: 1, messages, next: null };
  let savedPreference = true;
  const local = vi.fn(async (request: Record<string, unknown>) => {
    switch (request.kind) {
      case "accounts": return [{ provider, address: "owner@example.test", id: "owner" }];
      case "drafts": return [];
      case "readPreferences": return { autoDownloadMessageBody: savedPreference };
      case "writePreferences": {
        savedPreference = request.autoDownloadMessageBody === true;
        return { autoDownloadMessageBody: savedPreference };
      }
      default: throw Error("Unexpected local operation");
    }
  });
  const remote = vi.fn(async (request: Record<string, unknown>) => {
    const selected = messages.find(item => gmail ? item.id === request.id : item.uid === request.uid);
    switch (request.kind) {
      case "status": return { connected: true, read: true };
      case "credentialStatus": return { enabled: true, configured: true };
      case "cachedLabels":
      case "cachedFolders": return [];
      case "cachedPage":
      case "list":
      case "sync": return page;
      case "cachedBody":
        if (selected === messages[0]) return { ...selected, summary: selected, text: "Stored body", plainText: "Stored body" };
        if (gmail) return null;
        throw Error("mail_cache_empty");
      case "read": return { ...selected, summary: selected, text: "Downloaded body", plainText: "Downloaded body" };
      default: throw Error("Unexpected provider operation");
    }
  });
  const start = () => openMail(local as Invoke, gmail ? undefined : remote as Invoke, gmail ? remote as Invoke : undefined);
  const close = await start();
  fireEvent.click(screen.getByRole("button", { name: "Manage mail accounts" }));
  expect(screen.getByRole("region", { name: "Mail account management" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mail settings" }));
  const settings = () => within(screen.getByRole("region", { name: "Mail settings" }));
  const checkbox = () => settings().getByRole<HTMLInputElement>("checkbox", { name: "Automatically download the message body" });
  expect(screen.queryByRole("region", { name: "Mail account management" })).toBeNull();
  expect(checkbox().checked).toBe(true);
  fireEvent.click(checkbox());
  fireEvent.click(screen.getByRole("button", { name: "Back to mail" }));
  expect(savedPreference).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Mail settings" }));
  expect(checkbox().checked).toBe(true);
  fireEvent.click(checkbox());
  fireEvent.click(settings().getByRole("button", { name: "Save mail settings" }));
  await settings().findByText("Mail settings saved.");
  expect(savedPreference).toBe(false);
  await close();

  await start();
  fireEvent.click(screen.getByRole("button", { name: "Mail settings" }));
  await settings().findByRole("checkbox");
  expect(checkbox().checked).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Back to mail" }));
  const inbox = within(await screen.findByRole("region", { name: gmail ? "Gmail inbox" : "Alibaba Mail inbox" }));
  await act(async () => fireEvent.click(inbox.getByRole("button", { name: "Refresh from server" })));
  fireEvent.click(await inbox.findByRole("button", { name: /Cached online entry/ }));
  await inbox.findByText("Stored body");
  fireEvent.click(inbox.getByRole("button", { name: /Uncached online entry/ }));
  const manual = await inbox.findByRole("button", { name: "Download message body" });
  expect(remote.mock.calls.some(([request]) => request.kind === "read")).toBe(false);
  fireEvent.click(manual);
  await inbox.findByText("Downloaded body");

  fireEvent.click(screen.getByRole("button", { name: "Mail settings" }));
  fireEvent.click(settings().getByRole("button", { name: "Restore the default" }));
  expect(checkbox().checked).toBe(true);
  fireEvent.click(settings().getByRole("button", { name: "Save mail settings" }));
  await settings().findByText("Mail settings saved.");
  fireEvent.click(screen.getByRole("button", { name: "Back to mail" }));
  await act(async () => fireEvent.click(inbox.getByRole("button", { name: /Uncached online entry/ })));
  expect(remote.mock.calls.filter(([request]) => request.kind === "read")).toHaveLength(2);
  expect(local.mock.calls.filter(([request]) => request.kind === "writePreferences")).toEqual([
    [{ kind: "writePreferences", autoDownloadMessageBody: false }],
    [{ kind: "writePreferences", autoDownloadMessageBody: true }],
  ]);
});

it("retries reading settings and makes a failed write visible in the Chinese normal-entry view", async () => {
  setLocale("zh-CN");
  let loads = 0;
  let writes = 0;
  const local = vi.fn(async (request: Record<string, unknown>) => {
    switch (request.kind) {
      case "accounts": return [];
      case "readPreferences":
        if (++loads === 1) throw Error("mail_storage");
        return { autoDownloadMessageBody: true };
      case "writePreferences":
        if (++writes === 1) throw Error("mail_storage");
        return { autoDownloadMessageBody: request.autoDownloadMessageBody };
      default: throw Error("Unexpected mailbox operation");
    }
  });
  await openMail(local as Invoke);
  fireEvent.click(screen.getByRole("button", { name: "邮箱设置" }));
  const settings = within(screen.getByRole("region", { name: "邮箱设置" }));
  expect(settings.getByRole("alert").textContent).toContain("无法加载邮箱设置");
  expect(settings.queryByRole("checkbox")).toBeNull();
  fireEvent.click(settings.getByRole("button", { name: "重试" }));
  const control = await settings.findByRole<HTMLInputElement>("checkbox", { name: "打开邮件时自动下载正文" });
  expect(control.checked).toBe(true);
  fireEvent.click(control);
  const save = settings.getByRole("button", { name: "保存邮箱设置" });
  fireEvent.click(save);
  expect((await settings.findByRole("alert")).textContent).toContain("无法确认设置已保存");
  expect(control.checked).toBe(false);
  fireEvent.click(save);
  await settings.findByText("邮箱设置已保存。");
});
