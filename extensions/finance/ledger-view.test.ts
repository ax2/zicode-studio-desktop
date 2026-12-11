// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { PaperTradingLedger } from "./paper-trading";

it("renders existing simulated order and fill details and selects equal account names by ID", async () => {
  const directory = mkdtempSync(join(tmpdir(), "studio-finance-view-"));
  const file = join(directory, "paper-accounts.json");
  const first = {
    id: "first", name: "同名模拟账户", baseCurrency: "CNY", initialCash: 10000,
    createdAt: "2026-01-01T00:00:00Z",
    orders: [{ id: "preview-order", type: "limit", symbol: "TEST-A", side: "buy", quantity: 2,
      status: "pending", limitPrice: 120, feeBps: 0, createdAt: "2026-01-01T00:00:00Z" }],
    fills: [],
  };
  const second = {
    ...first, id: "second", orders: [],
    fills: [{ id: "preview-fill", symbol: "TEST-B", side: "buy", quantity: 1,
      price: 100, fee: 0, executedAt: "2026-01-01T00:00:00Z", source: "Synthetic" }],
  };
  const saved = JSON.stringify({ version: 1, accounts: { first, second } });
  writeFileSync(file, saved);
  const ledger = new PaperTradingLedger({ filePath: file });
  const invoke = vi.fn((_capability: string, input?: { accountId?: string }) => Promise.resolve(
    input?.accountId ? ledger.getAccount(input.accountId) : { accounts: ledger.listAccounts() },
  ));
  const view = new JSDOM(
    readFileSync(new URL("../../packages/finance-ledger-view/views/main.html", import.meta.url), "utf8"),
    {
      runScripts: "dangerously",
      beforeParse(window) {
        Object.defineProperty(window, "zicode", { value: {
          ready: async () => ({ locale: "zh-CN", theme: "dark" }),
          capabilities: { invoke },
        } });
      },
    },
  );
  try {
    const { document, Event } = view.window;
    const details = document.querySelector("#detail");
    const accounts = document.querySelector<HTMLSelectElement>("#accounts");
    if (!details || !accounts) throw new Error("missing account picker or details");
    await vi.waitFor(() => expect(details.textContent).toContain("TEST-A"));
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect([...accounts.options].map(option => [option.value, option.textContent])).toEqual([
      ["first", "同名模拟账户"], ["second", "同名模拟账户"],
    ]);
    accounts.value = "second";
    accounts.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(details.textContent).toContain("TEST-B"));
    expect(details.textContent).not.toContain("TEST-A");
    expect(invoke).toHaveBeenLastCalledWith("finance.ledger.read", { accountId: "second" });
    expect(readFileSync(file, "utf8")).toBe(saved);
  } finally {
    view.window.close();
    rmSync(file);
    rmdirSync(directory);
  }
});