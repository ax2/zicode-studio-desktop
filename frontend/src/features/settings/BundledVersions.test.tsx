import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { BundledVersions } from "./BundledVersions";

const files = ["blog", "browser", "mail", "notes", "tools", "visual-assets", "sdk"];
const expected = files.map(name => {
  const { revision, version } = JSON.parse(readFileSync(`studio-${name}.lock.json`, "utf8"));
  const repo = name === "tools" ? "ax2/zicode-tools" : `ax2/zicode-studio-${name}`;
  return { repo, revision, version: `v${version}` };
});
const manifest = expected.map(row => `${row.repo} ${row.version} ${row.revision}`).join("\n");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale("en");
});

async function openVersions(locale = "en") {
  setLocale(locale);
  const view = render(<BundledVersions />);
  const summary = view.getByText(locale === "en" ? "Built-in apps and SDK" : "内置应用与 SDK");
  expect(view.queryByRole("table")).toBeNull();
  fireEvent.click(summary);
  await view.findByRole("table");
  return { ...view, summary };
}

it("uses all seven frozen revisions offline, including commits without release tags", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const view = await openVersions("zh-CN");
  expect(view.getAllByRole("rowheader").map(n => n.textContent)).toEqual([
    "博客", "浏览器", "邮箱", "备忘", "工具中心", "视觉中心", "Studio SDK",
  ]);
  const rows = view.getAllByRole("row").slice(1);
  expect(rows).toHaveLength(expected.length);
  for (const [index, { repo, version, revision }] of expected.entries()) {
    const row = rows[index];
    expect(row.querySelector("td")?.textContent).toBe(version);
    const link = row.querySelector("a");
    expect(link?.href).toBe(`https://github.com/${repo}/commit/${revision}`);
    expect(link?.textContent).toBe(revision.slice(0, 10));
    expect(link?.title).toBe(revision);
    expect(link?.rel).toBe("noopener noreferrer");
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("copies only public pins on demand and exposes the same text for a manual retry", async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = await openVersions();
  const button = view.getByRole("button", { name: "Copy version list" });
  expect(writeText).not.toHaveBeenCalled();
  fireEvent.click(button);
  const field = await view.findByRole("textbox", { name: "Version list" }) as HTMLTextAreaElement;
  expect(field.readOnly).toBe(true);
  expect(field.value).toBe(manifest);
  expect(view.getByRole("status").textContent).toContain("manually");
  fireEvent.click(button);
  await view.findByText("Copied");
  expect(view.queryByRole("textbox")).toBeNull();
  expect(writeText.mock.calls).toEqual([[manifest], [manifest]]);
});

it("keeps a late clipboard result out of a reopened disclosure", async () => {
  let finish = () => {};
  const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = await openVersions();
  const copy = view.getByRole("button") as HTMLButtonElement;
  fireEvent.click(copy);
  expect(copy.disabled).toBe(true);
  fireEvent.click(copy);
  expect(writeText).toHaveBeenCalledTimes(1);
  fireEvent.click(view.summary);
  await waitFor(() => expect(view.container.querySelector("table")).toBeNull());
  fireEvent.click(view.summary);
  await view.findByRole("table");
  await act(async () => { finish(); });
  expect(view.getByRole("status").textContent).toBe("");
  expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(false);
});
