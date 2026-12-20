import { fireEvent, waitFor, within } from "@testing-library/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n.js";
import { showSessionTransfer } from "./browser-session-transfer.js";

beforeEach(() => {
  setLocale("en");
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});
afterEach(() => document.body.replaceChildren());
const state = {
  profileId: "profile-a",
  session: {
    revision: 3,
    tabs: [
      { id: "1", url: "https://example.test/a", group: { id: "g", name: "Selected group" } },
      { id: "2", url: "https://example.test/b", group: { id: "g", name: "Selected group" } },
      { id: "3", url: "https://example.test/c" },
    ],
  },
};
it("exports only the explicitly selected group in window order", async () => {
  const request = vi.fn(async () => ({ saved: 2 }));
  const screen = within(
    showSessionTransfer({ state, request, restored: vi.fn(), onClose: vi.fn() }),
  );
  fireEvent.click(screen.getByText("Selected group"));
  fireEvent.click(screen.getByText("Save selected tabs"));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      kind: "export",
      ids: ["1", "2"],
      revision: 3,
      profile: "profile-a",
    }),
  );
});
it("requires a separate confirmation in the destination and discards a cancelled review", async () => {
  const request = vi.fn(async (input) =>
    input.kind === "preview"
      ? {
          reviewId: "review",
          profile: "Profile B",
          tabs: [{ id: "new", url: "https://example.test/new" }],
          skipped: 1,
        }
      : { revision: 4 },
  );
  const restored = vi.fn();
  for (const apply of [false, true]) {
    const screen = within(showSessionTransfer({ state, request, restored, onClose: vi.fn() }));
    fireEvent.click(screen.getByText("Review session file"));
    await screen.findByText("https://example.test/new");
    expect(screen.getByText(/Profile B/)).toBeTruthy();
    expect(restored).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(apply ? "Add tabs to this profile" : "Close"));
    if (apply) {
      await waitFor(() => expect(restored).toHaveBeenCalledOnce());
    } else {
      await waitFor(() =>
        expect(request).toHaveBeenCalledWith({ kind: "cancel", reviewId: "review" }),
      );
    }
  }
});
it("explains skipped tabs in Chinese and disables an empty restore", async () => {
  setLocale("zh-CN");
  const request = vi.fn(async () => ({
    reviewId: "mixed",
    profile: "B",
    tabs: [],
    skipped: 6,
    skipReasons: { unsupported: 2, credentials: 1, tooLong: 3 },
  }));
  const screen = within(showSessionTransfer({ state, request, restored: vi.fn(), onClose: vi.fn() }));
  fireEvent.click(screen.getByText("选择并预览会话文件"));
  await screen.findByText("可添加 · 0");
  for (const label of ["已跳过 · 6", "不支持的网址 2", "含登录信息 1", "网址过长 3"]) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  expect(screen.getByText("确认追加到此配置").disabled).toBe(true);
});
