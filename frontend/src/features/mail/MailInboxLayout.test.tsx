import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { Mail, type Invoke } from "./index";

afterEach(() => { cleanup(); setLocale("en"); });

it.each(["gmail", "alibaba"] as const)("opens duplicate-named %s folders by stable ID and returns focus to the message list", async provider => {
  const isGmail = provider === "gmail";
  setLocale(isGmail ? "en" : "zh-CN");
  const ids = isGmail ? ["Label_42", "Label_71"] : ["Projects/2025/Archive", "Reference/Archive"];
  const directories = ids.map(id => ({ id, name: "Archive" }));
  const local = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "accounts") return [{ id: "mailbox", provider, address: "mailbox@example.test" }];
    if (request.kind === "drafts") return [];
    throw Error("Unexpected local request");
  });
  const remote = vi.fn(async (request: Record<string, unknown>) => {
    const directory = String(request[isGmail ? "label" : "folder"] ?? "INBOX");
    const subject = directory === ids[0] ? "First archive message" : directory === ids[1] ? "Second archive message" : "Inbox question";
    const entry = { id: "same-message-id", uid: 8, subject, from: "sender", sender: "sender", replyTo: "sender@example.test", date: "", snippet: "" };
    switch (request.kind) {
      case "status": return { connected: false };
      case "credentialStatus": return { enabled: true, configured: false };
      case "cachedLabels":
      case "cachedFolders": return directories;
      case "cachedPage": return isGmail ? { items: [entry], nextCursor: null } : { uidValidity: 2, messages: [entry], next: null };
      case "cachedBody": return { plainText: "Cached message body", text: "Cached message body" };
      default: throw Error("Unexpected provider operation");
    }
  });
  render(<Mail invoke={local as Invoke} gmailTransport={isGmail ? remote as Invoke : undefined} transport={isGmail ? undefined : remote as Invoke} />);

  const navigation = within(await screen.findByRole("navigation", { name: isGmail ? "Mailbox folders" : "邮箱文件夹" }));
  const first = await navigation.findByRole("button", { name: `Archive ${ids[0]}` });
  const second = await navigation.findByRole("button", { name: `Archive ${ids[1]}` });
  const list = within(screen.getByRole("region", { name: isGmail ? "Message list" : "邮件列表" }));
  await act(async () => fireEvent.click(first));
  const firstMessage = await list.findByRole("button", { name: /First archive message/ });
  expect(first.getAttribute("aria-current")).toBe("page");
  fireEvent.click(firstMessage);
  const reader = within(screen.getByRole("region", { name: isGmail ? "Reading pane" : "阅读区" }));
  await reader.findByText("Cached message body");
  const back = reader.getByRole("button", { name: isGmail ? "Back to message list" : "返回邮件列表" });
  expect(back.closest(".mail-inbox-layout")?.hasAttribute("data-reading")).toBe(true);
  fireEvent.click(back);
  expect(back.closest(".mail-inbox-layout")?.hasAttribute("data-reading")).toBe(false);
  expect(document.activeElement).toBe(firstMessage);

  fireEvent.click(second);
  await list.findByRole("button", { name: /Second archive message/ });
  expect(first.getAttribute("aria-current")).toBeNull();
  expect(second.getAttribute("aria-current")).toBe("page");
  expect(reader.queryByText("Cached message body")).toBeNull();
  expect(remote).toHaveBeenCalledWith(expect.objectContaining({ kind: "cachedPage", [isGmail ? "label" : "folder"]: ids[0] }));
  expect(remote).toHaveBeenCalledWith(expect.objectContaining({ kind: "cachedPage", [isGmail ? "label" : "folder"]: ids[1] }));
  expect(remote.mock.calls.every(([request]) =>
    ["status", "credentialStatus", "cachedLabels", "cachedFolders", "cachedPage", "cachedBody"].includes(String(request.kind)))).toBe(true);
});

it("cannot apply a late previous-account folder page to the new mailbox", async () => {
  const label = { id: "Label_42", name: "Archive" };
  let finishPage: (value: unknown) => void = () => {};
  const pending = new Promise(resolve => { finishPage = resolve; });
  const mailbox = (id: string) => ({ id, provider: "gmail", address: `${id}@example.test` });
  const local = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "accounts") return [mailbox("first"), mailbox("second")];
    if (request.kind === "drafts") return [];
    throw Error("Unexpected local request");
  });
  const result = (subject: string) => ({ items: [{ id: "same-id", subject, from: "sender", date: "", snippet: "" }], nextCursor: null });
  const gmail = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "status") return { connected: false };
    if (request.kind === "cachedLabels") return [label];
    if (request.kind === "cachedPage") {
      if (request.accountId === "first" && request.label === label.id) return pending;
      return result(request.accountId === "first" ? "First mailbox inbox" : "Second mailbox inbox");
    }
    throw Error("Unexpected Gmail request");
  });
  render(<Mail invoke={local as Invoke} gmailTransport={gmail as Invoke} />);
  const first = await screen.findByRole("button", { name: "Archive" });
  await act(async () => fireEvent.click(first));
  await waitFor(() => expect(gmail).toHaveBeenCalledWith(expect.objectContaining({
    kind: "cachedPage", accountId: "first", label: label.id,
  })));
  const picker = screen.getByRole("combobox", { name: "Mail account" });
  await act(async () => fireEvent.change(picker, { target: { value: "second" } }));
  const list = within(screen.getByRole("region", { name: "Message list" }));
  await list.findByRole("button", { name: /Second mailbox inbox/ });
  await act(async () => finishPage(result("Late first-account archive")));
  expect(list.queryByRole("button", { name: /Late first-account archive/ })).toBeNull();
  expect(list.getByRole("button", { name: /Second mailbox inbox/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Inbox", current: "page" })).toBeTruthy();
});

it.each(["gmail", "alibaba"] as const)("opens only declared %s folder branches and preserves selectable legacy folders offline", async provider => {
  const isGmail = provider === "gmail";
  const separator = isGmail ? "/" : ".";
  const row = (id: string, parts: string[]) => {
    const name = parts.join(separator);
    return isGmail ? { id, name, type: "user" } : { id: name, name, delimiter: separator };
  };
  const root = row("Label_10", ["Projects"]);
  const nested = row("Label_20", ["Projects", "Archive"]);
  const deeper = row("Label_30", ["Projects", "Archive", "Invoices"]);
  const orphan = row("Label_40", ["Projects", "Missing", "Standalone"]);
  const legacy = { id: isGmail ? "Label_50" : "Projects.Legacy", name: ["Projects", "Legacy"].join(separator) };
  const unlinked = isGmail ? { id: "SENT", name: "Projects/Sent", type: "system" }
    : { id: "Projects/Reference", name: "Projects/Reference", delimiter: "/" };
  const local = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "accounts") return [{ id: "mailbox", provider, address: "mailbox@example.test" }];
    if (request.kind === "drafts") return [];
    throw Error("Unexpected local request");
  });
  const remote = vi.fn(async (request: Record<string, unknown>) => {
    if (request.kind === "cachedLabels" || request.kind === "cachedFolders") return [orphan, nested, root, legacy, unlinked, deeper];
    if (request.kind === "status") return { connected: false };
    if (request.kind === "credentialStatus") return { enabled: true, configured: false };
    if (request.kind === "cachedPage") return isGmail ? { items: [], nextCursor: null }
      : { uidValidity: 2, messages: [], next: null };
    throw Error("Unexpected provider request");
  });
  render(<Mail invoke={local as Invoke} gmailTransport={isGmail ? remote as Invoke : undefined} transport={isGmail ? undefined : remote as Invoke} />);
  const nav = within(await screen.findByRole("navigation", { name: "Mailbox folders" }));
  const collapse = await nav.findByRole("button", { name: "Collapse Projects" });
  const nestedButton = nav.getByRole("button", { name: nested.name });
  const rootItem = collapse.closest("li");
  const orphanButton = nav.getByRole("button", { name: orphan.name });
  expect(rootItem?.contains(nestedButton)).toBe(true);
  expect(rootItem?.contains(orphanButton)).toBe(false);
  expect(rootItem?.contains(nav.getByRole("button", { name: legacy.name }))).toBe(false);
  expect(rootItem?.contains(nav.getByRole("button", { name: unlinked.name }))).toBe(false);
  expect(nav.queryByRole("button", { name: "Missing" })).toBeNull();

  fireEvent.click(collapse);
  expect(nav.getByRole("button", { name: "Expand Projects" }).getAttribute("aria-expanded")).toBe("false");
  expect(nav.queryByRole("button", { name: nested.name })).toBeNull();
  const picker = nav.getByRole("combobox", { name: isGmail ? "Gmail label" : "IMAP folder" });
  await act(async () => fireEvent.change(picker, { target: { value: deeper.id } }));
  expect(nav.getByRole("button", { name: "Collapse Projects" }).getAttribute("aria-expanded")).toBe("true");
  expect(nav.getByRole("button", { name: deeper.name, current: "page" })).toBeTruthy();

  await act(async () => fireEvent.click(nav.getByRole("button", { name: "Projects" })));
  expect(nav.getByRole("button", { name: "Projects", current: "page" })).toBeTruthy();
  await act(async () => fireEvent.click(nav.getByRole("button", { name: legacy.name })));
  expect(nav.getByRole("button", { name: legacy.name, current: "page" })).toBeTruthy();
  for (const id of [deeper.id, root.id, legacy.id]) {
    expect(remote).toHaveBeenCalledWith(expect.objectContaining({
      accountId: "mailbox", kind: "cachedPage", [isGmail ? "label" : "folder"]: id,
    }));
  }
});
