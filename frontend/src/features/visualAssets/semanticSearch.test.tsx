import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SemanticSearch } from "./SemanticSearch";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (s: string) => s }));
afterEach(cleanup);

it("retries local ranking without resending an already approved model search", async () => {
  let attempts = 0;
  const invoke = vi.fn(async (_command: string, { request }) => {
    if (request.kind === "queryModel" && request.action.kind === "catalog") {
      return {
        models: [{ provider: "fixture", model: "mock", name: "Fixture", endpoint: "https://unused.invalid" }],
      };
    }
    if (request.kind === "queryModel" && request.action.kind === "expand") {
      return { concepts: [request.action.query === "账单" ? "账单" : "费用"] };
    }
    if (request.kind === "searchConcepts") {
      if (++attempts === 1 || attempts === 3) throw new Error("visual_assets_busy");
      return { matches: [{ id: 8, name: "费用.png", matched: ["费用"] }] };
    }
    throw new Error("Unexpected request");
  });
  render(<SemanticSearch invoke={invoke} workspaceId="w" sceneId="s" libraryId="l" />);
  fireEvent.click(screen.getByText("Semantic search"));
  fireEvent.click(screen.getByRole("button", { name: "Load search models" }));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "开销" } });
  fireEvent.click(screen.getByRole("button", { name: "Review model search" }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Retry local search" }));
  expect(await screen.findByRole("button", { name: "费用.png" })).toBeTruthy();
  expect(invoke.mock.calls.filter(([, { request }]) => request.action?.kind === "expand")).toHaveLength(1);
  expect(invoke.mock.calls.filter(([, { request }]) => request.kind === "searchConcepts").map(([, args]) => args)).toEqual([
    { workspaceId: "w", request: { kind: "searchConcepts", libraryId: "l", query: "开销", concepts: ["费用"] } },
    { workspaceId: "w", request: { kind: "searchConcepts", libraryId: "l", query: "开销", concepts: ["费用"] } },
  ]);
  expect(screen.queryByRole("alert")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Review model search" }));
  await screen.findByRole("button", { name: "Retry local search" });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "账单" } });
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review model search" }));
  await waitFor(() => expect(invoke).toHaveBeenLastCalledWith("visual_assets_control", {
    workspaceId: "w",
    request: { kind: "searchConcepts", libraryId: "l", query: "账单", concepts: ["账单"] },
  }));
});

it("keeps the current matches and preview when a repeated review is canceled", async () => {
  let reviews = 0;
  let cancelReview: (() => void) | undefined;
  const invoke = vi.fn(async (_command: string, { request }) => {
    switch (request.kind) {
      case "queryModel":
        if (request.action.kind === "catalog") return {
          models: [{ provider: "fixture", model: "mock", name: "Fixture", endpoint: "https://unused.invalid" }],
        };
        reviews += 1;
        if (reviews === 1) return { concepts: ["费用"] };
        return new Promise(resolve => { cancelReview = () => resolve({ cancelled: true }); });
      case "searchConcepts":
        return { matches: [{ id: 8, name: "费用.png", matched: ["费用"] }] };
      case "preview":
        return { handle: "fixture-preview" };
      case "readPreview":
        return { mimeType: "image/png", base64: "aW1hZ2U=" };
      default:
        throw new Error("Unexpected request");
    }
  });
  render(<SemanticSearch invoke={invoke} workspaceId="w" sceneId="s" libraryId="l" />);
  fireEvent.click(screen.getByText("Semantic search"));
  fireEvent.click(screen.getByRole("button", { name: "Load search models" }));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "开销" } });
  const review = screen.getByRole("button", { name: "Review model search" });
  fireEvent.click(review);
  fireEvent.click(await screen.findByRole("button", { name: "费用.png" }));
  const image = await screen.findByAltText("费用.png");

  fireEvent.click(review);
  await waitFor(() => expect(cancelReview).toBeTypeOf("function"));
  await act(async () => cancelReview?.());

  expect(screen.getByRole("button", { name: "费用.png" })).toBeTruthy();
  expect(screen.getByAltText("费用.png")).toBe(image);
  expect(invoke.mock.calls.filter(([, args]) => args.request.kind === "searchConcepts")).toHaveLength(1);

  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "账单" } });
  expect(screen.queryByRole("button", { name: "费用.png" })).toBeNull();
  expect(screen.queryByAltText("费用.png")).toBeNull();
});

it("opens the second same-name result by stable ID, including long names", async () => {
  const name = "长文件名".repeat(30) + ".png";
  const invoke = vi.fn(async (_command: string, { request: r }) => {
    if (r.kind === "queryModel" && r.action.kind === "catalog")
      return {
        models: [{ provider: "local", model: "m", name: "Model", endpoint: "http://localhost" }],
      };
    if (r.kind === "queryModel") return { concepts: ["费用"] };
    if (r.kind === "searchConcepts")
      return {
        matches: [
          { id: 4, name, matched: ["费用"] },
          { id: 8, name, matched: ["费用"] },
        ],
      };
    if (r.kind === "preview") return { handle: "eight" };
    return { mimeType: "image/png", base64: "aW1hZ2U=" };
  });
  render(<SemanticSearch invoke={invoke} workspaceId="w" sceneId="s" libraryId="l" />);
  fireEvent.click(screen.getByText("Semantic search"));
  fireEvent.click(screen.getByText("Load search models"));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "开销" } });
  fireEvent.click(screen.getByText("Review model search"));
  fireEvent.click((await screen.findAllByRole("button", { name }))[1]);
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
      workspaceId: "w",
      request: { kind: "preview", libraryId: "l", assetId: 8, revision: 1 },
    }),
  );
  expect(invoke).toHaveBeenCalledWith("visual_assets_control", {
    workspaceId: "w",
    request: {
      kind: "queryModel",
      sceneId: "s",
      action: { kind: "expand", query: "开销", provider: "local", model: "m" },
    },
  });
});

it("opens the same review on Enter release and ignores an IME confirmation", async () => {
  let cancelReview: (() => void) | undefined;
  const invoke = vi.fn(async (_command: string, { request }) => {
    if (request.kind !== "queryModel") throw Error("Unexpected local search");
    if (request.action.kind === "catalog") return {
      models: [{ provider: "fixture", model: "mock", name: "Fixture", endpoint: "https://unused.invalid" }],
    };
    return new Promise(resolve => { cancelReview = () => resolve({ cancelled: true }); });
  });
  render(<SemanticSearch invoke={invoke} workspaceId="w" sceneId="s" libraryId="l" />);
  fireEvent.click(screen.getByText("Semantic search"));
  const input = screen.getByLabelText("Search phrase");
  const review = screen.getByRole("button", { name: "Review model search" });
  const down = (options = {}) => fireEvent.keyDown(input, { key: "Enter", ...options });
  const up = () => fireEvent.keyUp(input, { key: "Enter" });
  down(); up();
  expect(invoke).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText("Load search models"));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(input, { target: { value: "开销" } });
  fireEvent.compositionStart(input); down(); fireEvent.compositionEnd(input); up();
  down({ keyCode: 229 }); up();
  down({ ctrlKey: true }); up();
  down(); fireEvent.blur(input); up();
  expect(invoke).toHaveBeenCalledTimes(1);

  input.focus();
  down(); down({ repeat: true });
  expect(invoke).toHaveBeenCalledTimes(1);
  up();
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith("visual_assets_control", {
    workspaceId: "w",
    request: { kind: "queryModel", sceneId: "s", action: { kind: "expand", query: "开销", provider: "fixture", model: "mock" } },
  });
  expect(document.activeElement).toBe(input);
  expect((input as HTMLInputElement).readOnly).toBe(true);
  expect(review.matches(":disabled")).toBe(false);
  expect(review.getAttribute("aria-disabled")).toBe("true");
  down(); up();
  fireEvent.click(review);
  fireEvent.click(screen.getByRole("button", { name: "Load search models" }));
  expect(invoke).toHaveBeenCalledTimes(2);

  await act(async () => cancelReview?.());
  expect(document.activeElement).toBe(input);
  expect((input as HTMLInputElement).readOnly).toBe(false);
  expect(review.getAttribute("aria-disabled")).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("does not rank old-library results after the search view is unmounted", async () => {
  let finish!: (result: { concepts: string[] }) => void;
  const invoke = vi.fn(async (_command: string, { request }) => {
    if (request.kind === "queryModel" && request.action.kind === "catalog") return {
      models: [{ provider: "fixture", model: "local", name: "Fixture", endpoint: "https://unused.invalid" }],
    };
    if (request.kind === "queryModel") return new Promise<{ concepts: string[] }>(resolve => { finish = resolve; });
    if (request.kind === "searchConcepts") return { matches: [] };
    throw Error("unexpected request");
  });
  const view = render(<SemanticSearch invoke={invoke} workspaceId="old" sceneId="scene" libraryId="old-library" />);
  fireEvent.click(screen.getByText("Semantic search"));
  fireEvent.click(screen.getByRole("button", { name: "Load search models" }));
  fireEvent.change(await screen.findByLabelText("Search model"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("Search phrase"), { target: { value: "old phrase" } });
  fireEvent.click(screen.getByRole("button", { name: "Review model search" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  view.unmount();
  await act(async () => finish({ concepts: ["old"] }));
  expect(invoke.mock.calls.filter(([, args]) => args.request.kind === "searchConcepts")).toHaveLength(0);
});
