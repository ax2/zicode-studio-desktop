import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { Blog, type Invoke, type Site } from "./index";

afterEach(cleanup);

it("checks a selected publication from site details and locates it without rewriting the receipt", async () => {
  setLocale("en");
  const site: Site = {
    root: "C:/fixture/blog",
    defaultHomepage: { path: "dist/index.html", status: "found" },
    paths: [],
    localPublishing: true,
    homepagePicks: false,
    changedPaths: [],
    pendingPush: false,
  };
  const entry = {
    id: 42,
    source: "C:/fixture/blog/dist",
    destination: "C:/fixture/published/blog",
    digest: "b".repeat(64),
    files: 3,
    startedAt: "2026-12-07T20:00:00.000Z",
    completedAt: "2026-12-07T20:00:01.000Z",
    outcome: "verified",
    error: null,
  };
  const older = { ...entry, id: 41, completedAt: "2026-12-06T20:00:01.000Z" };
  const relocated = "C:/fixture/published/renamed-blog";
  const locations = [
    null,
    { status: "outsideAuthorizedFolder" },
    {
      status: "compared",
      destination: relocated,
      complete: false,
      changes: {
        "post/index.html": "changed",
        "image.png": "missing",
        "extra.txt": "added",
        "locked.css": "unreadable",
      },
    },
  ];
  const invoke = vi.fn(async (request) => {
    switch (request.action) {
      case "list":
        return site;
      case "listLocalPublications":
        return [entry, older];
      case "reviewLocalPublication":
        return { status: request.publicationId === 42 ? "targetUnavailable" : "baselineUnavailable" };
      case "locateLocalPublication":
        return locations.shift();
      default:
        throw Error("unexpected action");
    }
  }) as Invoke;

  const view = render(<Blog invoke={invoke} />);
  fireEvent.click(await view.findByText("Site details"));
  fireEvent.click(view.getByText("Recent local publications"));
  const [recentReceipt, legacyReceipt] = await view.findAllByText(/Published and verified locally/);
  const recentPanel = recentReceipt.closest("details");
  const legacyPanel = legacyReceipt.closest("details");
  if (!recentPanel || !legacyPanel) throw Error("Expected two receipt panels");
  fireEvent.click(recentReceipt);
  expect(invoke).toHaveBeenCalledTimes(2);
  const check = "Check published files (read-only)";
  const checkButton = within(recentPanel).getByRole("button", { name: check });
  fireEvent.click(checkButton);
  const unavailable = "The original publication folder is unavailable, moved, or replaced.";
  expect(await view.findByText(unavailable)).toBeTruthy();
  const locate = view.getByRole("button", { name: "Locate within authorized folder" });
  fireEvent.click(locate);
  await waitFor(() => expect(locate.hasAttribute("aria-disabled")).toBe(false));
  expect(view.getByText(unavailable)).toBeTruthy();
  fireEvent.click(locate);
  expect(
    await view.findByText("Choose the original publication folder within its authorized parent."),
  ).toBeTruthy();
  fireEvent.click(locate);
  expect(await view.findByText(relocated)).toBeTruthy();
  expect(document.activeElement).toBe(checkButton);
  expect(within(recentPanel).getByText(entry.destination)).toBeTruthy();
  expect(view.getByText(/The file check is incomplete/)).toBeTruthy();
  const changes = view.getByRole("list", { name: "Published file changes" });
  expect(within(changes).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
    "Changed file · post/index.html",
    "Missing file · image.png",
    "Added file · extra.txt",
    "Unreadable path · locked.css",
  ]);
  fireEvent.click(recentReceipt);
  fireEvent.click(legacyReceipt);
  fireEvent.click(within(legacyPanel).getByRole("button", { name: check }));
  expect(
    await view.findByText("This record has no file-by-file baseline or verified folder identity."),
  ).toBeTruthy();
  expect(vi.mocked(invoke).mock.calls.slice(2).map(([request]) => request)).toEqual([
    { action: "reviewLocalPublication", site: site.root, publicationId: 42 },
    ...Array.from({ length: 3 }, () => ({
      action: "locateLocalPublication",
      site: site.root,
      publicationId: 42,
    })),
    { action: "reviewLocalPublication", site: site.root, publicationId: 41 },
  ]);
});
