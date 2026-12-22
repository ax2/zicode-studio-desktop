import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Invoke } from "./AssetLibrary";
import { DuplicateReview } from "./DuplicateReview";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

function open(invoke: Invoke) {
  const view = render(<DuplicateReview workspaceId="work" libraryId="lib" invoke={invoke} />);
  fireEvent.click(screen.getByText("Review duplicate images"));
  fireEvent.click(screen.getByText("Check originals"));
  return view;
}

const a = { id: 1, name: "桥.png", digest: "A", tags: ["雨天"] };
const b = { id: 2, name: "桥.png", digest: "B" };
const first = { libraryId: "lib", page: { assets: [a, b], next: 2 } };

it("groups across pages by digest and distinguishes missing copies, annotations and sources", async () => {
  const invoke = vi
    .fn<Invoke>()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ relative: null, problem: null })
    .mockResolvedValueOnce({ relative: null, problem: null })
    .mockResolvedValueOnce({
      libraryId: "lib",
      page: {
        next: null,
        assets: [
          {
            ...a,
            id: 3,
            name: "副本.jpg",
            tags: [],
            referenced: true,
            vision: [{ approved: false, labels: ["hidden"] }],
          },
          { ...b, id: 4, name: "不同内容.png", previewLabels: ["天空"] },
        ],
      },
    })
    .mockResolvedValueOnce({ relative: "照片/副本.jpg", problem: "reference_source_missing" })
    .mockResolvedValueOnce({ relative: null, problem: null });
  open(invoke);
  await screen.findByText("2 groups · 4 entries · 1 unavailable");
  expect(invoke.mock.calls[3][1]).toEqual({
    workspaceId: "work",
    request: { kind: "list", duplicatesOnly: true, after: 2 },
  });
  expect(invoke.mock.calls[4][1].request).toEqual({
    kind: "checkDuplicate",
    libraryId: "lib",
    assetId: 3,
    digest: "A",
  });
  const groups = screen.getAllByText(/2 · 1 annotated/);
  expect(groups).toHaveLength(2);
  expect(screen.queryByText("天空")).toBeNull();
  for (const title of [...groups, screen.getByText(/Unavailable originals/)])
    fireEvent.click(title);
  await screen.findByText("天空");
  await waitFor(() =>
    expect(screen.getAllByText("Source file or folder is missing.")).toHaveLength(2),
  );
  expect(groups[0].closest("details")?.textContent).toContain("照片/副本.jpg");
  expect(groups[0].closest("details")?.textContent).not.toContain("不同内容.png");
  expect(groups[1].closest("details")?.textContent).toContain("天空");
  expect(screen.queryByText("hidden")).toBeNull();
});

it("discards late results after cancellation without reading the next file", async () => {
  let finish!: (result: unknown) => void;
  const invoke = vi
    .fn<Invoke>()
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce({ libraryId: "lib", page: { assets: [], next: null } });
  open(invoke);
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByText("Cancel scan"));
  expect(screen.getByText("Scan cancelled.")).toBeTruthy();
  fireEvent.click(screen.getByText("Check originals"));
  finish({ relative: null, problem: null });
  await screen.findByText("0 groups · 0 entries · 0 unavailable");
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("stops before reading another library", async () => {
  const invoke = vi.fn<Invoke>().mockResolvedValue({ ...first, libraryId: "other" });
  open(invoke);
  await screen.findByText(/Could not finish/);
  expect(invoke).toHaveBeenCalledTimes(1);
});
