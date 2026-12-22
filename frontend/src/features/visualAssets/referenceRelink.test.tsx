import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReferenceRelink } from "./ReferenceRelink";
import type { Invoke } from "./AssetLibrary";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

async function preview(stale = false) {
  const onUpdated = vi.fn();
  const invoke = vi.fn<Invoke>(async (_, args) => {
    const { action } = args.request as { action: { operation: string } };
    if (action.operation === "preview") return {
      token: "ticket", files: ["another.png", "copy.png"], unavailable: 1,
      rows: [{ asset: 1, previous: "old.png", matches: [0, 1] },
        { asset: 2, previous: "conflict.png", matches: [], conflict: true },
        { asset: 3, previous: "gone.png", matches: [] }],
    };
    if (stale) throw Error("reference_identity_changed");
    return { updated: 1 };
  });
  const assets = [1, 2, 3, 4, 5].map(id => ({ id, referenced: id !== 4, archivedReference: id === 5 }));
  render(<ReferenceRelink invoke={invoke} workspaceId="scope" libraryId="library" assets={assets} disabled={false} onUpdated={onUpdated} />);
  fireEvent.click(screen.getByText("Reconnect multiple originals"));
  fireEvent.click(screen.getByText("Choose replacement images"));
  await screen.findByText("Multiple matches");
  expect(invoke.mock.calls[0][1]).toEqual({ workspaceId: "scope", request: { libraryId: "library",
    kind: "relinkReferences", action: { operation: "preview", assets: [1, 2, 3] } } });
  expect(screen.getByText("No matching original")).toBeTruthy();
  expect(screen.getByText("Same name, different content")).toBeTruthy();
  expect((screen.getByText("Confirm reconnection · 0") as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "0" } });
  expect(screen.getByText("→ another.png")).toBeTruthy();
  return { invoke, onUpdated };
}

it("submits only explicit choices including file zero, without a renderer path", async () => {
  const { invoke, onUpdated } = await preview();
  fireEvent.click(screen.getByText("Confirm reconnection · 1"));
  await screen.findByText("Choose replacement images");
  expect(invoke.mock.calls[1][1].request).toEqual({ libraryId: "library", kind: "relinkReferences",
    action: { operation: "apply", token: "ticket", choices: [{ asset: 1, file: 0 }] } });
  expect(onUpdated).toHaveBeenCalledOnce();
});

it("discards the plan without changing any reference", async () => {
  const { invoke, onUpdated } = await preview();
  fireEvent.click(screen.getByText("Cancel"));
  await screen.findByText("Choose replacement images");
  expect(invoke.mock.calls[1][1].request).toMatchObject({ action: { operation: "cancel", token: "ticket" } });
  expect(onUpdated).not.toHaveBeenCalled();
});

it("requires a new preview after a stale grant", async () => {
  const { onUpdated } = await preview(true);
  fireEvent.click(screen.getByText("Confirm reconnection · 1"));
  await screen.findByRole("alert");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(onUpdated).not.toHaveBeenCalled();
});
