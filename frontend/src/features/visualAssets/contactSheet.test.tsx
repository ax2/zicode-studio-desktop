import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetLibrary, type Invoke } from "./AssetLibrary";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (key: string) => key }));
afterEach(cleanup);

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function library() {
  const submit = vi.fn<(request: unknown) => Promise<unknown>>();
  const invoke: Invoke = async (_, {request}) => {
    const { kind, after } = request as { kind: string; after: number };
    if (kind === "contactSheet") return submit(request);
    if (kind === "backupStatus") return { job: null };
    if (kind === "list") return {
      libraryId: "qa", contactSheetAvailable: true,
      page: { next: after ? null : 1, assets: [{ id: after ? 2 : 1, name: after ? "wide.png" : "tall.png", digest: "digest" }] },
    };
    throw Error("thumbnail unavailable");
  };
  const view = render(<AssetLibrary workspaceId="A" invoke={invoke} />);
  await screen.findByText("tall.png");
  click("Create contact sheet");
  click("Next");
  fireEvent.click(await screen.findByLabelText("Add to contact sheet · wide.png"));
  click("Previous");
  fireEvent.click(await screen.findByLabelText("Add to contact sheet · tall.png"));
  return { submit, view, invoke };
}

it("preserves cross-page order, previews before save and keeps the preview after cancellation or collision",async () => {
  const { submit } = await library();
  expect(submit).not.toHaveBeenCalled();
  submit.mockResolvedValueOnce({digest:"sha",base64:"YWJj"}).mockResolvedValueOnce({cancelled:true})
    .mockRejectedValueOnce("contact_sheet_exists").mockResolvedValueOnce({saved:true});
  click("Preview contact sheet");
  expect((await screen.findByAltText("Contact sheet preview")).getAttribute("src")).toBe("data:image/png;base64,YWJj");
  const request={kind:"contactSheet",libraryId:"qa",ids:[2,1]};
  expect(submit).toHaveBeenCalledWith(request);
  for(const notice of ["Save cancelled.","File already exists. Choose another PNG name.","Contact sheet saved."]) {
    click("Save PNG as…");
    await screen.findByText(notice);
    expect(submit).toHaveBeenLastCalledWith({...request,confirmedDigest:"sha"});
  }
  fireEvent.click(screen.getByTitle("Remove from sheet · wide.png"));
  expect(screen.queryByAltText("Contact sheet preview")).toBeNull();
  expect(screen.queryByText("Save PNG as…")).toBeNull();
});

it("identifies missing originals, invalidates stale previews and clears selections across workspaces",async () => {
  const { submit, view, invoke } = await library();
  submit.mockRejectedValueOnce("contact_sheet_missing_2").mockResolvedValueOnce({base64:"YWJj",digest:"sha"}).mockRejectedValueOnce("contact_sheet_changed");
  click("Preview contact sheet");
  await screen.findByText(/Image 2 is unavailable/);
  expect(screen.queryByText("Save PNG as…")).toBeNull();
  click("Preview contact sheet");
  await screen.findByAltText("Contact sheet preview");
  click("Save PNG as…");
  await screen.findByText("Images changed. Preview the contact sheet again.");
  expect(screen.queryByAltText("Contact sheet preview")).toBeNull();
  view.rerender(<AssetLibrary workspaceId="B" invoke={invoke} />);
  await screen.findByText("Create contact sheet");
  expect(screen.queryByTitle("Remove from sheet · wide.png")).toBeNull();
});
