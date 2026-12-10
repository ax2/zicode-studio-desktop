import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { FinanceLedgerOwnership, type LedgerOwnershipRequest } from "./FinanceLedgerOwnership";

afterEach(() => {
  cleanup();
  setLocale("zh-CN");
});

it("waits for confirmation, shows the intended workspace and supports cancellation", async () => {
  setLocale("en");
  const request = vi.fn<LedgerOwnershipRequest>()
    .mockResolvedValueOnce({ status: "unassigned" })
    .mockResolvedValueOnce({ reviewId: "review-1", workspace: "workspace-a" })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ reviewId: "review-2", workspace: "workspace-a" })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ status: "assigned" });
  const view = render(<FinanceLedgerOwnership scope="scope-a" request={request} />);
  fireEvent.click(await view.findByRole("button", { name: "Review ledger ownership" }));
  expect(await view.findByText("workspace-a")).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith("scope-a", { action: "cancel", id: "review-1" }));
  fireEvent.click(await view.findByRole("button", { name: "Review ledger ownership" }));
  fireEvent.click(await view.findByRole("button", { name: "Confirm ownership" }));
  expect(await view.findByText("This workspace is the confirmed owner.")).toBeTruthy();
  expect(request).toHaveBeenCalledWith("scope-a", { action: "confirm", id: "review-2", confirmed: true });
});

it("shows another workspace's assignment without offering to take it over", async () => {
  setLocale("en");
  const request = vi.fn<LedgerOwnershipRequest>().mockResolvedValue({ status: "otherWorkspace" });
  const view = render(<FinanceLedgerOwnership scope="scope-b" request={request} />);
  expect(await view.findByText("The ledger is assigned to another workspace.")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Review ledger ownership" })).toBeNull();
  expect(view.queryByRole("button", { name: "Clear ownership" })).toBeNull();
});

it("requires a second confirmation before clearing an existing workspace assignment", async () => {
  setLocale("en");
  const request = vi.fn<LedgerOwnershipRequest>()
    .mockResolvedValueOnce({ status: "assigned" })
    .mockResolvedValueOnce({ reviewId: "revoke-1", workspace: "workspace-a" })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ status: "unassigned" });
  const view = render(<FinanceLedgerOwnership scope="scope-a" request={request} />);
  fireEvent.click(await view.findByRole("button", { name: "Clear ownership" }));
  expect(await view.findByText("workspace-a")).toBeTruthy();
  expect(request).toHaveBeenLastCalledWith("scope-a", { action: "prepare", kind: "revoke" });
  fireEvent.click(view.getByRole("button", { name: "Confirm clearing ownership" }));
  expect(await view.findByText("The legacy simulation ledger has no confirmed workspace.")).toBeTruthy();
  expect(request).toHaveBeenCalledWith("scope-a", { action: "confirm", id: "revoke-1", confirmed: true });
});
