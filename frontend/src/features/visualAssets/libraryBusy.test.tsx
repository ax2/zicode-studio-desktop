import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetLibrary, type Invoke } from "./AssetLibrary";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

it("retries a temporarily busy filename search after paging", async () => {
  let searches = 0;
  const invoke = vi.fn<Invoke>(async (_command, { request }) => {
    const item = request as { kind: string; after?: number; query?: string };
    if (item.kind === "list") {
      if (item.query && ++searches === 1) throw "visual_assets_busy";
      return { libraryId: "library", page: {
        assets: [{ id: item.after ? 2 : 1, name: item.query ? "星光.png" : "ordinary.png", digest: "a" }],
        next: item.after || item.query ? null : 1,
      } };
    }
    if (item.kind === "backupStatus") return { job: null };
    throw "fixture_preview_unavailable";
  });
  render(<AssetLibrary invoke={invoke} workspaceId="w" />);
  await screen.findByText("ordinary.png");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await waitFor(() => expect(invoke.mock.calls.some(([, args]) => (args.request as { after?: number }).after === 1)).toBe(true));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search image filenames" }), { target: { value: "星光" } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(await screen.findByText("星光.png")).toBeTruthy();
  expect(searches).toBe(2);
});

it("does not retry an old workspace after it has been replaced", async () => {
  let oldCalls = 0;
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const item = args.request as { kind: string };
    if (item.kind === "list") {
      if (args.workspaceId === "old") { oldCalls++; throw "visual_assets_busy"; }
      return { libraryId: "new-library", page: { assets: [], next: null } };
    }
    if (item.kind === "backupStatus") return { job: null };
    throw "unexpected fixture request";
  });
  const view = render(<AssetLibrary invoke={invoke} workspaceId="old" />);
  await waitFor(() => expect(oldCalls).toBe(1));
  view.rerender(<AssetLibrary invoke={invoke} workspaceId="new" />);
  await screen.findByText("Import an image to start your visual library.");
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(oldCalls).toBe(1);
});

it("reports a long-lived busy condition after bounded list retries", async () => {
  let reads = 0;
  const invoke = vi.fn<Invoke>(async (_command, { request }) => {
    if ((request as { kind: string }).kind === "list") { reads++; throw "visual_assets_busy"; }
    return { job: null };
  });
  render(<AssetLibrary invoke={invoke} workspaceId="w" />);
  expect((await screen.findByRole("alert", {}, { timeout: 2000 })).textContent).toContain(
    "The visual library is busy. Wait for the current task to finish, then refresh.",
  );
  expect(reads).toBe(4);
});
