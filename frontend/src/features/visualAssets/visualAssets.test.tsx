import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { type Invoke, AssetLibrary as VisualAssetsApp } from "./AssetLibrary";
import { AssetTags } from "./AssetTags";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

it("saves comma-separated tags and filters by a saved tag together with the filename", async () => {
  let tags: string[] = [];
  let finishReload!: () => void;
  const reload = new Promise<void>((resolve) => { finishReload = resolve; });
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const request = args.request as { kind: string; tags?: string[] };
    if (request.kind === "backupStatus") return { job: null };
    if (request.kind === "setTags") {
      tags = request.tags ?? [];
      return { tags };
    }
    if (request.kind === "list") {
      if (tags.length > 0) await reload;
      return {
        libraryId: "library",
        page: { assets: [{ id: 1, name: "月光.png", digest: "a", tags }], next: null },
      };
    }
    throw new Error("missing preview");
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  const edit = await screen.findByRole("button", { name: "Edit tags for 月光.png" });
  edit.focus();
  fireEvent.click(edit);
  const field = screen.getByRole("textbox", { name: "Tags separated by commas" });
  expect(document.activeElement).toBe(field);
  fireEvent.change(field, { target: { value: " 主角，夜景 " } });
  fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
  await waitFor(() => expect(edit.isConnected).toBe(false));
  finishReload();
  await screen.findByRole("button", { name: "主角" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Edit tags for 月光.png" }));
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "workspace",
    request: {
      kind: "setTags",
      libraryId: "library",
      assetId: 1,
      previous: [],
      tags: ["主角", "夜景"],
    },
  });
  fireEvent.change(screen.getByRole("searchbox", { name: "Search image filenames" }), {
    target: { value: "月" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByRole("button", { name: "主角" }));
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
      workspaceId: "workspace",
      request: { kind: "list", after: 0, query: "月", tag: "主角" },
    }),
  );
});

it("returns focus to the same image after cancel but preserves an intentional focus change during save", async () => {
  let finish!: () => void;
  const onSave = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const onSaved = vi.fn();
  render(<>
    <button type="button">Outside action</button>
    <AssetTags assetId={1} name="fixture.png" tags={[]} disabled={false} onSave={onSave} onSaved={onSaved} onFilter={vi.fn()} />
  </>);
  const edit = () => screen.getByRole("button", { name: "Edit tags for fixture.png" });
  edit().focus();
  fireEvent.click(edit());
  const cancel = screen.getByRole("button", { name: "Cancel" });
  cancel.focus();
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(edit());
  expect(onSave).not.toHaveBeenCalled();

  fireEvent.click(edit());
  const save = screen.getByRole("button", { name: "Save tags" });
  save.focus();
  fireEvent.click(save);
  const outside = screen.getByRole("button", { name: "Outside action" });
  outside.focus();
  finish();
  await screen.findByRole("button", { name: "Edit tags for fixture.png" });
  expect(onSaved).toHaveBeenCalledWith(false);
  expect(document.activeElement).toBe(outside);
});

it("resets the cursor for a filename search and keeps restore disabled on an empty result", async () => {
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const request = args.request as { kind: string; after?: number; query?: string };
    if (request.kind === "backupStatus") return { job: null };
    if (request.kind === "list")
      return {
        libraryId: "library",
        page: {
          assets: request.query
            ? []
            : [
                {
                  id: request.after ? 2 : 1,
                  name: request.after ? "second.png" : "first.png",
                  digest: "a",
                },
              ],
          next: request.query || request.after ? null : 1,
        },
      };
    throw new Error("missing preview");
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  await screen.findByText("first.png");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("second.png");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search image filenames" }), {
    target: { value: "月光" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await screen.findByText("No filenames match this search.");
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "workspace",
    request: { kind: "list", after: 0, query: "月光" },
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Restore library" }).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  await screen.findByText("first.png");
});

it("keeps the pending semantic search through a filename refresh and resets it for a new workspace", async () => {
  let finishSearch!: (response: { concepts: string[] }) => void;
  const expansion = new Promise<{ concepts: string[] }>((resolve) => { finishSearch = resolve; });
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const request = args.request as { kind: string; action?: { kind: string } };
    if (request.kind === "backupStatus") return { job: null };
    if (request.kind === "list") return { libraryId: "library", page: { assets: [], next: null } };
    if (request.kind === "searchConcepts") {
      return { matches: [{ id: 4, name: "cost.png", matched: ["费用"] }] };
    }
    if (request.kind === "queryModel" && request.action?.kind === "catalog") {
      return {
        models: [{ provider: "local", model: "m", name: "Model", endpoint: "http://localhost" }],
      };
    }
    if (request.kind === "queryModel" && request.action?.kind === "expand") return expansion;
    throw new Error("Unexpected visual library request");
  });
  const { rerender } = render(<VisualAssetsApp invoke={invoke} workspaceId="first" sceneId="scene" />);
  const semantic = await screen.findByText("Semantic search");
  fireEvent.click(semantic);
  fireEvent.click(screen.getByRole("button", { name: "Load search models" }));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "开销" } });
  fireEvent.click(screen.getByRole("button", { name: "Review model search" }));

  fireEvent.change(screen.getByRole("searchbox", { name: "Search image filenames" }), {
    target: { value: "另一张" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  await screen.findByText("No filenames match this search.");
  finishSearch({ concepts: ["费用"] });
  await screen.findByRole("button", { name: "cost.png" });
  expect(screen.getByLabelText<HTMLInputElement>("Search phrase").value).toBe("开销");
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "first",
    request: { kind: "searchConcepts", libraryId: "library", query: "开销", concepts: ["费用"] },
  });
  expect(invoke.mock.calls.filter(([, { request }]) => (request as { kind: string }).kind === "queryModel")).toHaveLength(2);

  rerender(<VisualAssetsApp invoke={invoke} workspaceId="second" sceneId="scene" />);
  const nextSemantic = await screen.findByText("Semantic search");
  expect(nextSemantic.closest("details")?.open).toBe(false);
  fireEvent.click(nextSemantic);
  expect(screen.getByLabelText<HTMLInputElement>("Search phrase").value).toBe("");
  expect(screen.queryByRole("button", { name: "cost.png" })).toBeNull();
});

it("reloads committed assets after a partial import and shows failures and exact matches", async () => {
  let imported = false;
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const request = args.request as { kind: string };
    if (request.kind === "backupStatus") return { job: null };
    if (request.kind === "importBatch") {
      imported = true;
      return {
        items: [
          { name: "valid.png", position: 0, status: "imported" },
          { name: "bad.png", position: 1, status: "failed" },
          {
            name: "copy.png",
            position: 2,
            status: "imported",
            duplicateOf: { id: 1, name: "valid.png" },
          },
        ],
      };
    }
    if (request.kind === "list")
      return {
        libraryId: "library",
        page: { assets: imported ? [{ id: 1, name: "valid.png", digest: "a" }] : [], next: null },
      };
    throw new Error("missing preview");
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  await screen.findByText("Import an image to start your visual library.");
  fireEvent.click(screen.getByRole("button", { name: "Import images" }));
  await screen.findByText("valid.png");
  expect(screen.getByText("Imported 2 of 3 images.")).toBeTruthy();
  expect(screen.getByText(/bad.png · Could not import/)).toBeTruthy();
  expect(screen.getByText("copy.png · Same original as valid.png (asset #1).")).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "workspace",
    request: { kind: "importBatch" },
  });
});

it("paginates and keeps saved assets visible when previews fail", async () => {
  const invoke = vi.fn<Invoke>(async (_command, args) => {
    const request = args.request as { kind: string; after?: number };
    if (request.kind === "backupStatus") return { job: null };
    if (request.kind === "list")
      return {
        libraryId: "library",
        page: {
          assets: [
            {
              id: request.after ? 2 : 1,
              name: request.after ? "second.png" : "first.png",
              digest: "a",
            },
          ],
          next: request.after ? null : 1,
        },
      };
    throw new Error("missing thumbnail");
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  await screen.findByText("first.png");
  await screen.findByText("Preview unavailable");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  await screen.findByText("second.png");
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  await screen.findByText("first.png");
});

it("stops issuing previews after the view is unmounted", async () => {
  let finish: (value: unknown) => void = () => {};
  const invoke = vi.fn<Invoke>((_command, args) => {
    if ((args.request as { kind: string }).kind === "backupStatus")
      return Promise.resolve({ job: null });
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const view = render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  view.unmount();
  finish({
    libraryId: "library",
    page: { assets: [{ id: 1, name: "old.png", digest: "a" }], next: null },
  });
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  expect(
    invoke.mock.calls.some(([, args]) => (args.request as { kind: string }).kind === "preview"),
  ).toBe(false);
});
