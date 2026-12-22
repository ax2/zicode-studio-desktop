import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { type Invoke, AssetLibrary as VisualAssetsApp } from "./AssetLibrary";
import { CharacterPanel } from "./CharacterPanel";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

it("saves independent character revisions and approves the reviewed asset revisions", async () => {
  const actions: Record<string, unknown>[] = [];
  let created = false;
  let appearance = false;
  let approved = false;
  let referenceLookupBusy = true;
  const assets = [
    { id: 1, name: "One.png" },
    { id: 2, name: "Two.png" },
  ];
  const invoke = vi.fn<Invoke>(async (_command, { request: input }) => {
    const request = input as { kind: string; libraryId?: string; action?: Record<string, unknown> };
    if (request.kind === "list")
      return {
        libraryId: "library",
        charactersAvailable: true,
        hasCharacters: created,
        page: { assets, next: null },
      };
    if (request.kind === "preview") return { handle: "preview" };
    if (request.kind === "readPreview") return { mimeType: "image/png", base64: "AA==" };
    if (request.kind !== "characters" || !request.action) return { job: null };
    expect(request.libraryId).toBe("library");
    const action = request.action;
    actions.push(action);
    switch (action.kind) {
      case "list":
        return { entries: created ? [{ id: "role", name: "绘光" }] : [], next: null };
      case "create":
        created = true;
        return { id: "role" };
      case "revisions":
        return {
          entries:
            action.facet === "identity"
              ? [{ version: 1, text: "绘制光源的旅人" }]
              : appearance
                ? [{ version: 1, text: "红色旅袍" }]
                : [],
          next: null,
        };
      case "append":
        appearance = true;
        return { version: 1 };
      case "referenceSets":
        if (referenceLookupBusy) {
          referenceLookupBusy = false;
          throw new Error("visual_assets_busy");
        }
        return {
          entries: approved
            ? [
                {
                  id: 1,
                  name: "已审",
                  references: [
                    { assetId: 2, revision: 1, name: "Two.png", sha256: "f".repeat(64) },
                    { assetId: 1, revision: 1, name: "One.png", sha256: "a".repeat(64) },
                  ],
                },
              ]
            : [],
          next: null,
        };
      case "approveReferences":
        approved = true;
        return { id: 1 };
      default:
        throw new Error("Unexpected character request");
    }
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  const panel = await screen.findByRole("button", { name: "Characters" });
  expect(actions).toHaveLength(0);
  fireEvent.click(panel);
  fireEvent.click(screen.getByText("New character"));
  fireEvent.change(screen.getByRole("textbox", { name: "Character name" }), {
    target: { value: "绘光" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Initial identity" }), {
    target: { value: "绘制光源的旅人" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create character" }));
  await waitFor(() =>
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Identity" }).value).toBe(
      "绘制光源的旅人",
    ),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Character versions" }), {
    target: { value: "appearance" },
  });
  const version = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Appearance" });
  await waitFor(() => expect(version.disabled).toBe(false));
  fireEvent.change(version, { target: { value: "红色旅袍" } });
  fireEvent.click(screen.getByRole("button", { name: "Save new version" }));
  await screen.findByText("Version 1");
  expect(actions).toContainEqual({
    kind: "append",
    id: "role",
    facet: "appearance",
    previous: null,
    text: "红色旅袍",
  });

  fireEvent.change(screen.getByRole("textbox", { name: "Reference set name" }), {
    target: { value: "已审" },
  });
  const picker = screen.getByRole("combobox", { name: "Reference image" });
  for (const id of ["2", "1"]) {
    fireEvent.change(picker, { target: { value: id } });
    fireEvent.click(screen.getByRole("button", { name: "Add reference image" }));
  }
  expect(actions.some((action) => action.kind === "approveReferences")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Approve reference set" }));
  await screen.findByText("已审 (2)");
  expect(actions).toContainEqual({
    kind: "approveReferences",
    id: "role",
    requestId: expect.any(String),
    name: "已审",
    references: [
      { assetId: 2, revision: 1 },
      { assetId: 1, revision: 1 },
    ],
  });
});

it("offers a newly approved reference to an open recipe without changing its draft", async () => {
  const references = [{
    id: 9,
    name: "Existing set",
    references: [{ assetId: 1, revision: 1, name: "Old.png", sha256: "a".repeat(64) }],
  }];
  const invoke = vi.fn<Invoke>(async (_command, { request: input }) => {
    const request = input as { kind: string; action?: Record<string, unknown> };
    if (request.kind === "list") {
      return {
        libraryId: "library",
        charactersAvailable: true,
        hasCharacters: true,
        page: { assets: [{ id: 2, name: "New.png" }], next: null },
      };
    }
    if (request.kind !== "characters" || !request.action) return {};
    const action = request.action;
    switch (action.kind) {
      case "list":
        return { entries: [{ id: "character", name: "Traveler" }], next: null };
      case "revisions":
        return { entries: action.facet === "identity" ? [{ version: 3, text: "Traveler" }] : [], next: null };
      case "referenceSets":
        return { entries: [...references], next: null };
      case "approveReferences":
        references.unshift({
          id: 10,
          name: String(action.name),
          references: [{ assetId: 2, revision: 1, name: "New.png", sha256: "b".repeat(64) }],
        });
        return { id: 10 };
      case "recipes":
        return { entries: [], next: null };
      default:
        throw new Error("Unexpected character request");
    }
  });
  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" />);
  fireEvent.click(await screen.findByRole("button", { name: "Characters" }));
  await screen.findByRole("option", { name: "Traveler" });
  fireEvent.change(screen.getByRole("combobox", { name: "Choose character" }), { target: { value: "character" } });
  fireEvent.click(screen.getByRole("button", { name: "Generation recipes" }));
  const approved = screen.getByRole<HTMLSelectElement>("combobox", { name: "Approved reference set" });
  await screen.findByRole("option", { name: "Existing set · 9" });
  fireEvent.change(approved, { target: { value: "9" } });
  const prompt = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Generation prompt" });
  const name = screen.getByRole<HTMLInputElement>("textbox", { name: "Recipe name" });
  fireEvent.change(prompt, { target: { value: "Keep this draft" } });
  fireEvent.change(name, { target: { value: "Draft recipe" } });

  fireEvent.change(screen.getByRole("textbox", { name: "Reference set name" }), { target: { value: "New set" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Reference image" }), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Add reference image" }));
  fireEvent.click(screen.getByRole("button", { name: "Approve reference set" }));
  await screen.findByText("New set (1)");
  await screen.findByRole("option", { name: "New set · 10" });
  expect(screen.getByRole("combobox", { name: "Approved reference set" })).toBe(approved);
  expect(approved.value).toBe("9");
  expect(prompt.value).toBe("Keep this draft");
  expect(name.value).toBe("Draft recipe");
  fireEvent.change(approved, { target: { value: "10" } });
  expect(approved.value).toBe("10");
});

it("keeps an uncertain generation scoped to its character after closing the character panel", async () => {
  const draft = { identityVersion: 1, appearanceVersion: null, styleVersion: null, referenceSetId: null, prompt: "synthetic", negativePrompt: "", settingsJson: "{}" };
  const invoke = vi.fn<Invoke>(async (_command, input) => {
    const request = input.request as { kind: string; action: Record<string, unknown> };
    const action = request.action;
    if (request.kind === "generation") {
      if (action.kind === "list") return { attempts: [] };
      if (action.kind === "plan") return { token: "token", plan: { port: 8188, budget: { providerFeeLimit: 0 }, inputs: { settings: { checkpoint: "fixture", width: 512, height: 512, steps: 20, cfg: 7, seed: "1", denoise: 1 }, references: [], positive: "synthetic", negative: "" } } };
      if (action.kind === "confirm") throw Error("receipt lost");
    }
    if (request.kind === "characters") {
      if (action.kind === "list") return { entries: [{ id: "role", name: "First" }, { id: "other", name: "Second" }], next: null };
      if (action.kind === "revisions") return { entries: [{ version: 1, text: "Identity" }], next: null };
      if (action.kind === "referenceSets") return { entries: [], next: null };
      if (action.kind === "recipes") return { entries: [{ id: "recipe", name: "Recipe" }], next: null };
      if (action.kind === "recipeVersions") return { entries: [{ version: 1, draft }], next: null };
      if (action.kind === "recipeInputs") return { recipe: { version: 1, draft }, identity: "Identity", appearance: null, style: null, referenceSet: null };
    }
    throw Error("Unexpected request");
  });
  const view = render(<CharacterPanel key="isolated-library" invoke={invoke} workspaceId="isolated" libraryId="library" assets={[]} disabled={false} onChanged={vi.fn()} />);
  const openCharacter = async (id: string) => {
    const choice = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Choose character" });
    await screen.findByRole("option", { name: id === "role" ? "First" : "Second" });
    fireEvent.change(choice, { target: { value: id } });
    fireEvent.click(screen.getByRole("button", { name: "Generation recipes" }));
    await screen.findByRole("option", { name: "Recipe" });
    fireEvent.change(screen.getByRole("combobox", { name: "Choose generation recipe" }), { target: { value: "recipe" } });
    fireEvent.click(await screen.findByRole("button", { name: "Review recipe version 1" }));
    fireEvent.click(await screen.findByRole("button", { name: "Local ComfyUI generation" }));
  };
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  await openCharacter("role");
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review local generation" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Review local generation" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm local generation" }));
  await screen.findByRole("button", { name: "Start another plan after checking" });
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  await openCharacter("other");
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review local generation" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  await openCharacter("role");
  await screen.findByRole("button", { name: "Start another plan after checking" });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review local generation" }).disabled).toBe(true);
  view.rerender(<CharacterPanel key="other-library" invoke={invoke} workspaceId="isolated" libraryId="other-library" assets={[]} disabled={false} onChanged={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Characters" }));
  await openCharacter("role");
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review local generation" }).disabled).toBe(false));
});