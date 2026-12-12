import { act, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { number, percent } from "./financeWorkbenchLogic";
import { setupFinanceWorkbench } from "./index";
import type { FinanceLedgerEntry } from "./FinanceLedgerView";

function mountWorkbench(
  target: { sceneId: string } = { sceneId: "finance" },
  overrides: Record<string, unknown> = {},
) {
  const navigation = document.createElement("aside");
  navigation.id = "plugin-navigation";
  const content = document.createElement("main");
  content.id = "plugin-content";
  document.body.append(navigation, content);
  const call =
    (overrides.call as ReturnType<typeof vi.fn>) ?? vi.fn(async () => ({ ok: true, data: {} }));
  const workbench = setupFinanceWorkbench({
    configGateway: { call },
    getTarget: () => target,
    ...overrides,
  });
  if (!workbench) throw new Error("workbench mount failed");
  workbench.renderNavigation(navigation);
  workbench.renderContent(content);
  return { navigation, content, workbench, call };
}

function submitForm(container: HTMLElement, viewId: string) {
  const form = container.querySelector(`[data-finance-view="${viewId}"] form`) as HTMLFormElement;
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  return form;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("finance workbench", () => {
  it("formats percentages and numbers even when the backend returns numeric strings", () => {
    expect(percent(0.1234)).toBe("12.34%");
    expect(percent("0.05")).toBe("5.00%");
    expect(percent("not-a-number")).toBe("—");
    expect(percent(null)).toBe("—");

    expect(number(1234.5)).not.toBe("—");
    expect(number("9876")).not.toBe("—");
    expect(number("")).toBe("—");
    expect(number(undefined)).toBe("—");
  });

  it("renders Finance navigation and one exclusive main view with a scene guard", () => {
    const targetRef = { current: { sceneId: "finance" } };
    const { navigation, content, workbench } = mountWorkbench(undefined, {
      getTarget: () => targetRef.current,
    });

    expect(navigation.textContent).toContain("数据能力发现");
    expect(content.textContent).toContain(t("Optional QVeris market data"));
    expect(content.querySelectorAll(".finance-plugin-section")).toHaveLength(1);

    workbench.selectView("backtest");
    expect(content.textContent).toContain("策略回测");
    expect(content.textContent).not.toContain("多因子选股器");

    targetRef.current = { sceneId: "programming" };
    workbench.setTarget();
    expect(content.textContent).toContain("金融工作台");
    expect(content.textContent).toContain("打开金融工作台");
    expect(content.textContent).not.toContain("场景");
    expect(navigation.querySelector<HTMLButtonElement>(".finance-nav-item")?.disabled).toBe(true);
  });

  it("opens the dedicated workbench session directly without a second configuration choice", async () => {
    const openConfiguration = vi.fn();
    const openSceneSettings = vi.fn();
    const createFinanceSession = vi.fn(async () => ({ ok: true }));
    const { content } = mountWorkbench(
      { sceneId: "programming" },
      {
        openConfiguration,
        openSceneSettings,
        createFinanceSession,
      },
    );

    const sceneButton = content.querySelector<HTMLButtonElement>(
      ".finance-scene-guard .ui-button--secondary",
    );
    expect(sceneButton).toBeNull();
    expect(openSceneSettings).not.toHaveBeenCalled();
    expect(openConfiguration).not.toHaveBeenCalled();

    const sessionButton = content.querySelector<HTMLButtonElement>(
      ".finance-scene-guard .ui-button--primary",
    );
    if (!sessionButton) throw new Error("missing new-session button");
    fireEvent.click(sessionButton);
    await waitFor(() => expect(createFinanceSession).toHaveBeenCalledTimes(1));
  });



  it.each(["stale read", "idle revocation", "unresponsive Host"])(
    "requires session consent and restores the original ledger after %s", async (reason) => {
      const left = { sceneId: "finance", workspaceId: "left", sessionId: "left-session", instanceId: "left-runtime" };
      const right = { ...left, workspaceId: "right", sessionId: "right-session", instanceId: "right-runtime" };
      let target = left;
      const id = "scoped-ledger";
      const account = { id: "first", name: "Same name", baseCurrency: "CNY", cash: 100, positions: [{ symbol: "OTHER" }],
        orders: [{ id: "synthetic-order", symbol: "TEST" }], fills: [{ id: "synthetic-fill", symbol: "TEST" }] };
      const call = vi.fn(async (_method, params) => ({ ok: true, data: params?.accountId ? account : { accounts: [account] } }));
      const requests: Array<{ target: typeof left; command: { action: string; id?: string } }> = [];
      let available = true;
      const ledgerFetch = vi.fn(async (path: string, options: RequestInit) => {
        const value = JSON.parse(String(options.body));
        if (path.endsWith("legacy-ledger-ownership")) return new Response('{"status":"assigned"}');
        requests.push(value);
        if (value.command.action === "prepare") return Response.json({ id, workspace: "Left workspace" });
        if (value.command.action === "observe") {
          if (available) return Response.json({ active: true });
          if (reason === "unresponsive Host") return new Promise<Response>((_, reject) => {
            options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
          return Response.json({}, { status: 403 });
        }
        if (value.command.action === "check" && !available) return Response.json({}, { status: 409 });
        return Response.json({ approved: true });
      });
      const teardown = vi.fn();
      const mount = vi.fn<FinanceLedgerEntry["mount"]>(() => teardown);
      const { content, workbench } = mountWorkbench(left, {
        getTarget: () => target,
        call,
        ledgerFetch,
        ledgerEntry: { revision: () => "package-1", subscribe: () => () => {}, mount },
      });
      await act(async () => { workbench.selectView("paper"); });
      const button = (label: string) => {
        const found = [...content.querySelectorAll("button")].find(item => item.textContent?.trim() === t(label));
        if (!found) throw new Error(label);
        return found;
      };
      fireEvent.click(button("Open read-only ledger"));
      await waitFor(() => expect(content.textContent).toContain("Left workspace"));
      expect(mount).not.toHaveBeenCalled();
      vi.useFakeTimers();
      try {
        await act(async () => { fireEvent.click(button("Allow this session")); });
        expect(mount).toHaveBeenCalledTimes(1);
        const guarded = mount.mock.calls[0]?.[1];
        if (!guarded) throw new Error("missing scoped View mount");
        expect(await guarded.verify()).toBe(true);
        expect(await guarded.read()).toEqual({ accounts: [{ id: "first", name: "Same name" }] });
        expect(await guarded.read("first")).toEqual({
          name: "Same name", baseCurrency: "CNY", cash: 100, orders: account.orders, fills: account.fills,
        });
        expect(call).toHaveBeenCalledWith("finance_paper_accounts", { action: "get", accountId: "first" }, { target: left });
        expect(requests).toContainEqual({ target: left, command: { action: "confirm", id, confirmed: true } });
        if (reason === "stale read") {
          available = false;
          await act(async () => { expect(await guarded.verify()).toBe(false); });
        } else {
          await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
          expect(requests.at(-1)?.command.action).toBe("observe");
          expect(teardown).not.toHaveBeenCalled();
          available = false;
          await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
          expect(requests.filter(r => r.command.action === "observe")).toHaveLength(2);
        }
        expect(teardown).toHaveBeenCalledTimes(1);
        expect(requests.at(-1)).toEqual({ target: left, command: { action: "revoke", id } });
        expect(content.textContent).toContain(t("The read-only ledger is unavailable. Check ownership or use the built-in workbench."));
        expect(button("Open read-only ledger").disabled).toBe(false);
        expect(content.textContent).toContain("Same name");

        await act(async () => {
          target = right;
          workbench.setTarget();
        });
        await expect(guarded.read("first")).rejects.toThrow("finance_ledger_view_changed");
      } finally {
        workbench.destroy();
        vi.useRealTimers();
      }
    });
  it("drops a Finance ownership preview when the current workspace changes", async () => {
    const left = { sceneId: "finance", workspaceId: "left", sessionId: "left-session", instanceId: "left-runtime" };
    const right = { sceneId: "finance", workspaceId: "right", sessionId: "right-session", instanceId: "right-runtime" };
    let target = left;
    let finishFirst: (response: Response) => void = () => {};
    const sent: Array<{ target: typeof left; command: { action: string } }> = [];
    const ledgerFetch = vi.fn(async (_path: string, options: RequestInit) => {
      const body = JSON.parse(options.body as string);
      sent.push(body);
      if (body.command.action === "prepare") {
        return new Promise<Response>((resolve) => { finishFirst = resolve; });
      }
      return new Response(JSON.stringify({ status: body.target.workspaceId === "left"
        ? "unassigned" : "otherWorkspace" }));
    });
    const { content, workbench } = mountWorkbench(left, { getTarget: () => target, ledgerFetch });
    await act(async () => { workbench.selectView("paper"); });
    const review = [...content.querySelectorAll("button")].find((button) => button.textContent === t("Review ledger ownership"));
    if (!review) throw new Error("missing ownership review button");
    fireEvent.click(review);
    await waitFor(() => expect(sent).toContainEqual({ target: left, command: { action: "prepare", kind: "assign" } }));

    await act(async () => {
      target = right;
      workbench.setTarget();
    });
    expect(content.textContent).toContain(t("The ledger is assigned to another workspace."));
    await act(async () => {
      finishFirst(new Response(JSON.stringify({ reviewId: "left-review", workspace: "old-workspace-label" })));
    });
    expect(content.textContent).not.toContain("old-workspace-label");
    expect(content.textContent).not.toContain(t("Confirm ownership"));
    expect(sent.at(-1)).toEqual({ target: right, command: { action: "status" } });
    workbench.destroy();
  });


  it("loads the status and shows Connected when the Finance key is configured", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_status") {
        return { ok: true, data: { qveris: { configured: true } } };
      }
      if (op === "finance_paper_accounts" || op === "finance_research_workspace") {
        return { ok: true, data: {} };
      }
      throw new Error(`unexpected ${op}`);
    });
    const { content, workbench } = mountWorkbench({ sceneId: "finance" }, { call });

    await workbench.openPanel();
    await vi.waitFor(() => expect(content.textContent).toContain("已配置密钥"));
  });

  it("shows a beginner quick-start path in the finance scene", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_status") {
        return { ok: true, data: { qveris: { configured: true } } };
      }
      if (op === "finance_paper_accounts" || op === "finance_research_workspace") {
        return { ok: true, data: {} };
      }
      return { ok: true, data: {} };
    });
    const { content, workbench } = mountWorkbench({ sceneId: "finance" }, { call });

    await workbench.openPanel();
    await vi.waitFor(() => expect(content.textContent).toContain("如何开始"));
    expect(content.textContent).toContain("为标的创建一张研究卡。");
    expect(content.textContent).toContain("用模拟账户跟踪结果。");
  });

  it("renders discovered capabilities and deterministic backtest metrics", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_discover") {
        return {
          ok: true,
          data: {
            results: [
              {
                tool_id: "market.history.v1",
                name: "Historical prices",
                provider_name: "Market Data",
                expected_cost: "3 credits",
              },
            ],
          },
        };
      }
      if (op === "finance_backtest") {
        return {
          ok: true,
          data: {
            metrics: {
              totalReturn: 0.12,
              cagr: 0.1,
              maxDrawdown: -0.08,
              sharpeRatio: 1.2,
              finalEquity: 112000,
              completedTrades: 3,
            },
          },
        };
      }
      if (op === "finance_paper_accounts" || op === "finance_research_workspace") {
        return { ok: true, data: {} };
      }
      throw new Error(`unexpected ${op}`);
    });
    const artifactGateway = {
      create: vi.fn(
        async (_sceneId: string, _workspaceId: string, _artifact: Record<string, unknown>) => ({
          artifact: {},
        }),
      ),
    };
    const { content, workbench } = mountWorkbench(
      { sceneId: "finance" },
      { call, artifactGateway },
    );

    workbench.selectView("discovery");
    fireEvent.change(
      content.querySelector('[data-finance-view="discovery"] input') as HTMLInputElement,
      { target: { value: "historical prices" } },
    );
    submitForm(content, "discovery");
    await vi.waitFor(() => expect(content.textContent).toContain("Historical prices"));

    workbench.selectView("backtest");
    fireEvent.change(
      content.querySelector('[data-finance-view="backtest"] textarea') as HTMLTextAreaElement,
      { target: { value: "{}" } },
    );
    submitForm(content, "backtest");
    await vi.waitFor(() => expect(content.textContent).toContain("12.00%"));
    await vi.waitFor(() => expect(artifactGateway.create).toHaveBeenCalledOnce());
    expect(artifactGateway.create).toHaveBeenCalledWith(
      "finance",
      "",
      expect.objectContaining({
        pluginId: "com.zicode.finance",
        kind: "report",
        provenance: { engine: "finance.backtest.local", deterministic: true },
        content: expect.objectContaining({
          input: {},
          result: expect.objectContaining({ metrics: expect.any(Object) }),
        }),
      }),
    );

    const copyButton = [...content.querySelectorAll("button")].find((button) =>
      (button.textContent ?? "").includes("复制结果"),
    ) as HTMLButtonElement;
    expect(copyButton).toBeTruthy();
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    fireEvent.click(copyButton);
    await vi.waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(String(writeText.mock.calls[0][0])).toContain("totalReturn");

    const downloadButton = [...content.querySelectorAll("button")].find((button) =>
      (button.textContent ?? "").includes("下载"),
    ) as HTMLButtonElement;
    expect(downloadButton).toBeTruthy();
    const createObjectURL = vi.fn(() => "blob:mock");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", {
      value: createObjectURL,
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: revokeObjectURL,
      configurable: true,
    });
    const anchorClick = vi.fn();
    const originalClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = anchorClick;
    try {
      fireEvent.click(downloadButton);
      expect(createObjectURL).toHaveBeenCalled();
      expect(anchorClick).toHaveBeenCalledTimes(1);
    } finally {
      HTMLAnchorElement.prototype.click = originalClick;
    }
  });

  it("renders factor coverage and paper-account balances without HTML injection", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_screen") {
        return {
          ok: true,
          data: {
            results: [
              { rank: 1, symbol: "<img src=x onerror=alert(1)>", score: 1.25, coverage: 0.75 },
            ],
          },
        };
      }
      if (op === "finance_paper_accounts") {
        return {
          ok: true,
          data: {
            accounts: [
              {
                id: "paper-1",
                name: "A股模拟盘",
                baseCurrency: "CNY",
                cash: 998000,
                positionCount: 1,
              },
            ],
          },
        };
      }
      if (op === "finance_qveris_usage") {
        return {
          ok: true,
          data: {
            usage: {
              data: {
                items: [{ charge_outcome: "charged" }],
                total: 4,
                summary: { total_count: 4, settled_credits: 12 },
              },
            },
            ledger: {
              data: {
                items: [{ balance_after: { total_available_credits: 988 } }],
              },
            },
          },
        };
      }
      if (op === "finance_status") return { ok: true, data: { qveris: { configured: true } } };
      if (op === "finance_research_workspace") {
        return { ok: true, data: {} };
      }
      throw new Error(`unexpected ${op}`);
    });
    const artifactGateway = {
      create: vi.fn(
        async (_sceneId: string, _workspaceId: string, _artifact: Record<string, unknown>) => ({
          artifact: {},
        }),
      ),
    };
    const { content, workbench } = mountWorkbench(
      { sceneId: "finance" },
      { call, artifactGateway },
    );

    workbench.selectView("screening");
    fireEvent.change(
      content.querySelector('[data-finance-view="screening"] textarea') as HTMLTextAreaElement,
      { target: { value: "{}" } },
    );
    submitForm(content, "screening");
    await vi.waitFor(() => expect(content.textContent).toContain("75.00%"));
    expect(content.querySelector("img")).toBeNull();
    await vi.waitFor(() => expect(artifactGateway.create).toHaveBeenCalledOnce());
    expect(artifactGateway.create.mock.calls[0][2]).toMatchObject({
      kind: "report",
      provenance: { engine: "finance.screen.local", deterministic: true },
    });

    workbench.selectView("paper");
    content
      .querySelector('[data-finance-view="paper"] button')
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(content.textContent).toContain("998,000"));

    workbench.selectView("overview");
    const usageButton = content.querySelector<HTMLButtonElement>(
      '[data-finance-view="overview"] button',
    );
    await vi.waitFor(() => expect(usageButton?.disabled).toBe(false));
    fireEvent.click(usageButton as HTMLButtonElement);
    await vi.waitFor(() => expect(content.textContent).toContain("988"));
  });

  it("archives saved snapshots and keeps successful results visible if archival fails", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_market_data") return { ok: true, data: { snapshotId: "snapshot-1" } };
      if (op === "finance_backtest") {
        return {
          ok: true,
          data: {
            metrics: {
              totalReturn: 0.05,
              cagr: 0.04,
              maxDrawdown: -0.02,
              sharpeRatio: 0.8,
              finalEquity: 105000,
              completedTrades: 1,
            },
          },
        };
      }
      if (op === "finance_paper_accounts" || op === "finance_research_workspace") {
        return { ok: true, data: {} };
      }
      throw new Error(`unexpected ${op}`);
    });
    const artifactGateway = {
      create: vi
        .fn()
        .mockResolvedValueOnce({ artifact: {} })
        .mockRejectedValueOnce(new Error("artifact unavailable")),
    };
    const notify = vi.fn();
    const { content, workbench } = mountWorkbench(
      { sceneId: "finance" },
      { call, artifactGateway, notify },
    );

    workbench.selectView("snapshots");
    fireEvent.change(
      content.querySelector('[data-finance-view="snapshots"] textarea') as HTMLTextAreaElement,
      {
        target: {
          value: JSON.stringify({
            kind: "quote",
            symbol: "600519.SH",
            asOf: "2026-07-31T08:00:00Z",
            source: { provider: "QVeris", executionId: "run-1" },
            payload: { price: 1400 },
          }),
        },
      },
    );
    submitForm(content, "snapshots");
    await vi.waitFor(() => expect(artifactGateway.create).toHaveBeenCalledOnce());
    expect(artifactGateway.create.mock.calls[0][2]).toMatchObject({
      kind: "dataset",
      provenance: {
        engine: "finance.market-data",
        asOf: "2026-07-31T08:00:00Z",
      },
    });

    workbench.selectView("backtest");
    fireEvent.change(
      content.querySelector('[data-finance-view="backtest"] textarea') as HTMLTextAreaElement,
      { target: { value: "{}" } },
    );
    submitForm(content, "backtest");
    await vi.waitFor(() => expect(content.textContent).toContain("5.00%"));
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          message: "结果已显示，但无法添加到产物库",
        }),
      ),
    );
  });

  it("confirms before removing a research card", async () => {
    const call = vi.fn(async (op: string) => {
      if (op === "finance_research_workspace") {
        return { ok: true, data: { cards: [{ id: "c1", symbol: "AAPL", title: "Apple" }] } };
      }
      return { ok: true, data: {} };
    });
    const confirmRemove = vi.fn(() => false);
    const { content, workbench } = mountWorkbench({ sceneId: "finance" }, { call, confirmRemove });
    workbench.selectView("research");
    await vi.waitFor(() => expect(content.querySelector(".finance-research-card")).toBeTruthy());
    const removeButton = Array.from(
      content.querySelectorAll<HTMLButtonElement>(".finance-research-card button"),
    ).find((button) => /移除|Remove/.test((button.textContent ?? "").trim()));
    if (!removeButton) throw new Error("missing research-card remove button");
    removeButton.click();
    await vi.waitFor(() => expect(confirmRemove).toHaveBeenCalledTimes(1));
    expect(call).not.toHaveBeenCalledWith(
      "finance_research_workspace",
      expect.objectContaining({ action: "remove" }),
    );
  });

  it("preserves JSON input when switching views", async () => {
    const { content, workbench } = mountWorkbench({ sceneId: "finance" });
    workbench.selectView("backtest");
    const backtest = content.querySelector(
      '[data-finance-view="backtest"] textarea',
    ) as HTMLTextAreaElement;
    fireEvent.change(backtest, { target: { value: '{"foo":"bar"}' } });
    expect(backtest.value).toBe('{"foo":"bar"}');

    workbench.selectView("screening");
    workbench.selectView("backtest");
    const restored = content.querySelector(
      '[data-finance-view="backtest"] textarea',
    ) as HTMLTextAreaElement;
    expect(restored.value).toBe('{"foo":"bar"}');
  });

  it("formats compact JSON in JSON-driven forms", async () => {
    const { content, workbench } = mountWorkbench({ sceneId: "finance" });
    workbench.selectView("backtest");
    const backtest = content.querySelector(
      '[data-finance-view="backtest"] textarea',
    ) as HTMLTextAreaElement;
    fireEvent.change(backtest, { target: { value: '{"bars":[1,2],"strategy":{"type":"sma"}}' } });

    const formatButton = [...content.querySelectorAll("button")].find((button) =>
      (button.textContent ?? "").includes("格式化 JSON"),
    ) as HTMLButtonElement;
    fireEvent.click(formatButton);

    expect(JSON.parse(backtest.value)).toEqual({ bars: [1, 2], strategy: { type: "sma" } });
    expect(backtest.value).toContain("\n");
  });
});

it("does not show a previous session's paper accounts after the session changes", async () => {
  const target = {
    current: { sceneId: "finance", workspaceId: "workspace-a", sessionId: "session-a" },
  };
  const pending: Array<(value: unknown) => void> = [];
  const call = vi.fn((op: string) =>
    op === "finance_paper_accounts"
      ? new Promise((resolve) => pending.push(resolve))
      : Promise.resolve({ ok: true, data: {} }),
  );
  const { content, workbench } = mountWorkbench(undefined, {
    call,
    getTarget: () => target.current,
  });
  workbench.selectView("paper");
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  target.current = { sceneId: "finance", workspaceId: "workspace-b", sessionId: "session-b" };
  workbench.setTarget();
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  pending[1]({ ok: true, data: { accounts: [{ id: "b", name: "Account B" }] } });
  await vi.waitFor(() => expect(content.textContent).toContain("Account B"));
  await act(async () => {
    pending[0]({ ok: true, data: { accounts: [{ id: "a", name: "Account A" }] } });
    await Promise.resolve();
  });
  await vi.waitFor(() => expect(content.textContent).not.toContain("Account A"));
  expect(content.textContent).toContain("Account B");
  workbench.destroy();
});

it("clears old accounts immediately and ignores old replies after returning to the same session", async () => {
  const target = { current: { sceneId: "finance", workspaceId: "a", sessionId: "a" } };
  const pending: Array<(value: unknown) => void> = [];
  const call = vi.fn((op: string) =>
    op === "finance_paper_accounts"
      ? new Promise((resolve) => pending.push(resolve))
      : Promise.resolve({ ok: true, data: {} }),
  );
  const { content, workbench } = mountWorkbench(undefined, {
    call,
    getTarget: () => target.current,
  });
  workbench.selectView("paper");
  pending[0]({ ok: true, data: { accounts: [{ id: "a", name: "Old A" }] } });
  await vi.waitFor(() => expect(content.textContent).toContain("Old A"));
  workbench.selectView("paper");
  target.current = { sceneId: "finance", workspaceId: "b", sessionId: "b" };
  workbench.setTarget();
  expect(content.textContent).not.toContain("Old A");
  target.current = { sceneId: "finance", workspaceId: "a", sessionId: "a" };
  workbench.setTarget();
  expect(pending).toHaveLength(4);
  pending[3]({ ok: true, data: { accounts: [{ id: "fresh", name: "Fresh A" }] } });
  await vi.waitFor(() => expect(content.textContent).toContain("Fresh A"));
  await act(async () => {
    pending[1]({ ok: true, data: { accounts: [{ id: "stale", name: "Stale A" }] } });
    await Promise.resolve();
  });
  expect(content.textContent).not.toContain("Stale A");
  expect(content.textContent).toContain("Fresh A");
  workbench.destroy();
});

it("does not remove an account from the next session after delayed confirmation", async () => {
  const target = { current: { sceneId: "finance", workspaceId: "a", sessionId: "a" } };
  let confirm: (value: boolean) => void = () => {};
  const confirmRemove = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        confirm = resolve;
      }),
  );
  const call = vi.fn(async (op: string, params?: { action?: string }) =>
    op === "finance_paper_accounts" && params?.action === "list"
      ? { ok: true, data: { accounts: [{ id: "a", name: "Account A" }] } }
      : { ok: true, data: {} },
  );
  const { content, workbench } = mountWorkbench(undefined, {
    call,
    confirmRemove,
    getTarget: () => target.current,
  });
  workbench.selectView("paper");
  await vi.waitFor(() => expect(content.textContent).toContain("Account A"));
  const button = [...content.querySelectorAll(".finance-paper-account button")].find((item) =>
    item.textContent?.includes("移除"),
  );
  if (!button) throw new Error("missing remove button");
  fireEvent.click(button);
  target.current = { sceneId: "finance", workspaceId: "b", sessionId: "b" };
  workbench.setTarget();
  await act(async () => {
    confirm(true);
    await Promise.resolve();
  });
  expect(
    call.mock.calls.some(
      ([op, params]) => op === "finance_paper_accounts" && params?.action === "remove",
    ),
  ).toBe(false);
  workbench.destroy();
});
