import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Invoke } from "./AssetLibrary";
import { VisualAssetsApp } from "./VisualAssetsApp";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

const original = {
  filename: "fixed-original.png", assetId: 51, revision: 1, sha256: "a".repeat(64),
};
const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=";
const missing = "The archived original version is unavailable. The generation history was kept.";
const changed = "The visual library changed. Open the result from its generation history.";
const recipe = { version: 1, draft: { identityVersion: 1, appearanceVersion: null,
  styleVersion: null, referenceSetId: null, prompt: "Fixed illustration", negativePrompt: "", settingsJson: "{}" } };

function fixture({ unavailable = false, open }: { unavailable?: boolean; open?: () => Promise<unknown> } = {}) {
  return vi.fn<Invoke>(async (_command, { request, workspaceId }) => {
    const input = request as { kind: string; libraryId?: string; action?: { kind: string } };
    const libraryId = workspaceId === "one" ? "library-one" : "library-two";
    if (input.kind === "list") return {
      libraryId, charactersAvailable: true, page: {
        assets: workspaceId === "two" ? [{ id: original.assetId, name: "other-image.png", digest: "b".repeat(64), tags: [] }] : [],
        next: null,
      },
    };
    if (input.kind === "characters") {
      switch (input.action?.kind) {
        case "list": return { entries: [{ id: "role", name: "Fixed character" }], next: null };
        case "recipes": return { entries: [{ id: "recipe", name: "Fixed recipe" }], next: null };
        case "recipeVersions": return { entries: [recipe], next: null };
        case "recipeInputs": return { recipe, identity: "Fixed identity", appearance: null, style: null, referenceSet: null };
        default: return { entries: [], next: null };
      }
    }
    if (input.kind === "generation") {
      if (input.action?.kind !== "list") throw new Error("Opening history must never start, refresh, or regenerate a model job");
      return { attempts: [{ id: "attempt", port: 8188, state: "ready",
        outputs: [{ filename: original.filename, subfolder: "zicode" }],
        archived: [unavailable ? { ...original, sha256: null } : original],
      }] };
    }
    if (input.kind === "openGenerationArchive") {
      if (open) return open();
      if (unavailable) throw new Error("visual_assets_generation_archive_missing");
      return { archived: original, preview: { handle: "original-thumbnail" } };
    }
    if (input.kind === "preview") return { handle: "current-library-thumbnail" };
    if (input.kind === "readPreview") return { mimeType: "image/png", base64 };
    return {};
  });
}

async function enterHistory() {
  fireEvent.click(screen.getByRole("button", { name: "Materials and library" }));
  fireEvent.click(await screen.findByRole("button", { name: "Characters" }));
  await screen.findByRole("option", { name: "Fixed character" });
  fireEvent.change(screen.getByRole("combobox", { name: "Choose character" }), { target: { value: "role" } });
  fireEvent.click(screen.getByRole("button", { name: "Generation recipes" }));
  await screen.findByRole("option", { name: "Fixed recipe" });
  fireEvent.change(screen.getByRole("combobox", { name: "Choose generation recipe" }), { target: { value: "recipe" } });
  fireEvent.click(await screen.findByRole("button", { name: "Review recipe version 1" }));
  fireEvent.click(await screen.findByRole("button", { name: "Local ComfyUI generation" }));
  return screen.findByRole("button", { name: "Open in library" });
}

it("opens the exact archived revision from the normal history, returns focus and reopens after remount", async () => {
  const invoke = fixture();
  const view = render(<VisualAssetsApp workspaceId="one" invoke={invoke} />);
  const opener = await enterHistory();
  fireEvent.click(opener);
  const detail = screen.getByRole("region", { name: "Archived original version" });
  expect(document.activeElement).toBe(within(detail).getByRole("heading"));
  expect((await within(detail).findByRole("img", { name: original.filename })).getAttribute("src")).toBe(`data:image/png;base64,${base64}`);
  expect(within(detail).getByText("Asset ID · #51 · Revision 1")).toBeTruthy();
  expect(within(detail).getByText(original.sha256)).toBeTruthy();
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "one", request: {
      kind: "openGenerationArchive", libraryId: "library-one", attemptId: "attempt", filename: original.filename,
    },
  });
  fireEvent.click(within(detail).getByRole("button", { name: "Back to generation history" }));
  expect(document.activeElement).toBe(opener);
  expect(screen.queryByRole("region", { name: "Archived original version" })).toBeNull();
  view.unmount();
  render(<VisualAssetsApp workspaceId="one" invoke={invoke} />);
  fireEvent.click(await enterHistory());
  expect(await within(screen.getByRole("region", { name: "Archived original version" })).findByRole("img")).toBeTruthy();
});

it("preserves an unavailable archived record instead of presenting it as an unarchived image", async () => {
  const invoke = fixture({ unavailable: true });
  render(<VisualAssetsApp workspaceId="one" invoke={invoke} />);
  const opener = await enterHistory();
  expect(screen.queryByRole("button", { name: "Preview generated image" })).toBeNull();
  fireEvent.click(opener);
  expect(await screen.findByText(missing)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to generation history" }));
  expect(document.activeElement).toBe(opener);
  expect(screen.getByText(original.filename)).toBeTruthy();
  expect(invoke.mock.calls.some(([, { request }]) => (request as { kind: string }).kind === "readPreview")).toBe(false);
});

it("discards a pending open after workspace changes even when the other library has the same asset ID", async () => {
  let release!: (value: unknown) => void;
  const invoke = fixture({ open: () => new Promise(resolve => { release = resolve; }) });
  const view = render(<VisualAssetsApp workspaceId="one" invoke={invoke} />);
  fireEvent.click(await enterHistory());
  view.rerender(<VisualAssetsApp workspaceId="two" invoke={invoke} />);
  await act(async () => release({ archived: original, preview: { handle: "old-library-thumbnail" } }));
  expect(await screen.findByText(changed)).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "Archived original version" })).queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Back to generation history" }));
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Materials and library" }));
  const requests = invoke.mock.calls.map(([, args]) => args.request as { kind: string; handle?: string });
  expect(requests.filter(request => request.kind === "openGenerationArchive")).toHaveLength(1);
  expect(requests.some(request => request.handle === "old-library-thumbnail")).toBe(false);
});
