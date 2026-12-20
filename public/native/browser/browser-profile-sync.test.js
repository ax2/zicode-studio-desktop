import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { getLocale, setLocale } from "../../i18n.js";
import { setupBrowserApp } from "./browser-app.js";
import { checkBookmarkRetry } from "../../../scripts/probes/bookmark-approval-retry.mjs";

const prototype = HTMLDialogElement.prototype;
const original = Object.getOwnPropertyDescriptors(prototype);
const locale = getLocale();
const source = "synthetic-a", target = "synthetic-b", peer = "synthetic-c";
const fingerprint = "a".repeat(64);
const profiles = { defaultProfileId: source, currentProfileId: source, profiles: [{ id: target, name: "Studio profile B" }] };
let app;

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  Object.defineProperty(prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(prototype, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});

afterEach(async () => {
  await app?.canDeactivate();
  app = null;
  document.body.replaceChildren();
  for (const name of ["showModal", "close"]) {
    if (original[name]) Object.defineProperty(prototype, name, original[name]);
    else delete prototype[name];
  }
  vi.unstubAllGlobals();
  setLocale(locale);
});

async function openSync(handler, privateWindow = false) {
  const requests = [];
  const invoke = async (name, args) => {
    if (name === "browser_get_state") return {
      profileId: source, private: privateWindow, searchEngine: "baidu", verticalTabs: true,
      session: { revision: 0, activeTab: null, tabs: [] },
    };
    if (name === "browser_control") {
      if (args.request.kind === "status") return { surfaceRevision: 0, tabs: [] };
      if (args.request.kind === "profileSync") {
        const request = args.request.request;
        requests.push(request);
        return request.kind === "profiles" ? profiles : handler(request);
      }
    }
    return {};
  };
  app = setupBrowserApp({ invoke });
  const root = document.createElement("main");
  document.body.append(root);
  app.renderContent(root);
  await waitFor(() => expect(root.querySelector(".browser-search-engine").disabled).toBe(false));
  const menu = root.querySelector(".browser-options");
  menu.open = true;
  fireEvent.click(root.querySelector('button[data-i18n-text="Browser profile sync"]'));
  if (privateWindow) {
    await app.canDeactivate();
    return { requests };
  }
  const dialog = await within(document.body).findByRole("dialog", { name: "Browser profile sync" });
  return { screen: within(dialog), requests };
}

it("binds the normal settings entry to B, previews only selected values, and requires the fingerprint confirmation", async () => {
  const { screen, requests } = await openSync(({ kind, profileId }) => {
    if (kind === "state") return { deviceFingerprint: "b".repeat(64), card: "public-code", peerFingerprint: fingerprint };
    if (kind === "previewSend") return {
      reviewId: "pending-transfer", profileId, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: { kind: "send", changes: [{ field: "searchEngine", value: "google" }] },
    };
    if (kind === "approve") return { kind: "send", transfer: "encrypted-code" };
    return null;
  });
  const pick = screen.getByRole("combobox", { name: "Browser profile" });
  await screen.findByText("Paired device");
  await waitFor(() => expect(pick.disabled).toBe(false));
  fireEvent.change(pick, { target: { value: target } });
  await waitFor(() => expect(pick.disabled).toBe(false));
  const scope = screen.getByRole("group", { name: "Settings to transfer" });
  const engine = within(scope).getByRole("checkbox", { name: "Search engine" });
  engine.click();
  expect(engine.checked).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Review settings to send" }));
  const approve = await screen.findByRole("button", { name: "Approve and create transfer" });
  expect(approve.disabled).toBe(true);
  expect(screen.getByText("Google").textContent).toBe("Google");
  expect(screen.getByText(peer).textContent).toBe(peer);
  expect(requests).toContainEqual({ kind: "previewSend", profileId: target, fields: ["searchEngine"] });
  expect(requests.some(request => request.kind === "approve")).toBe(false);
  const verified = screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." });
  verified.click();
  expect(verified.checked).toBe(true);
  fireEvent.click(approve);
  expect((await screen.findByRole("textbox", { name: "Encrypted transfer code" })).value).toBe("encrypted-code");
  expect(requests).toContainEqual({
    kind: "approve", profileId: target, reviewId: "pending-transfer", fingerprint, confirmed: true,
  });
});

it("explains unavailable bookmarks and approves only selectable entries in the normal receive review", async () => {
  const { screen, requests } = await openSync(({ kind, profileId }) => {
    if (kind === "state") return { deviceFingerprint: "b".repeat(64), card: "public-code", peerFingerprint: fingerprint };
    if (kind === "previewReceive") return {
      reviewId: "pending-bookmarks", profileId, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: {
        kind: "receiveBookmarks",
        tree: {
          folders: [
            { id: "shared", title: "Shared folder", parentId: null, position: 0 },
            { id: "renamed", title: "Renamed folder", parentId: null, position: 1 },
          ],
          bookmarks: [
            { id: "new", title: "New child", url: "https://example.test/new", folderId: "shared", position: 0 },
            { id: "existing", title: "Existing child", url: "https://example.test/existing", folderId: "shared", position: 1 },
            { id: "blocked", title: "Blocked child", url: "https://example.test/blocked", folderId: "renamed", position: 0 },
          ],
        },
        selectionExclusions: [
          { id: "shared", reason: "existingParent" },
          { id: "renamed", reason: "incompatibleFolder" },
          { id: "existing", reason: "existingBookmark" },
          { id: "blocked", reason: "incompatibleFolder" },
        ],
      },
    };
    if (kind === "approve") return { kind: "receiveBookmarks" };
    return null;
  });
  const transfer = await screen.findByRole("textbox", { name: "Received encrypted transfer code" });
  fireEvent.input(transfer, { target: { value: "encrypted-bookmarks" } });
  fireEvent.click(screen.getByRole("button", { name: "Review received settings" }));
  const tree = within(await screen.findByRole("group", { name: "Select bookmarks and folders" }));
  expect(tree.getByRole("checkbox", { name: /Shared folder/ }).disabled).toBe(true);
  expect(tree.getByRole("checkbox", { name: /Renamed folder/ }).disabled).toBe(true);
  expect(tree.getByRole("checkbox", { name: /Existing child/ }).disabled).toBe(true);
  expect(tree.getByRole("checkbox", { name: /Blocked child/ }).disabled).toBe(true);
  expect(tree.getAllByText("A folder conflict with an existing entry prevents adding this item.")).toHaveLength(2);
  const fresh = tree.getByRole("checkbox", { name: /New child/ });
  expect(fresh.disabled).toBe(false);
  const verified = screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." });
  const approve = screen.getByRole("button", { name: "Approve and add bookmarks" });
  expect(approve.disabled).toBe(true);
  verified.click();
  expect(approve.disabled).toBe(true);
  fresh.click();
  expect(approve.disabled).toBe(false);
  fireEvent.click(approve);
  expect(await screen.findByText("Browser bookmarks added")).toBeTruthy();
  expect(requests).toContainEqual({
    kind: "approve", profileId: source, reviewId: "pending-bookmarks", fingerprint, confirmed: true, bookmarkIds: ["new"],
  });
});

const bookmark = (id, title, position) => ({ id, title, position, url: "https://example.test/", folderId: null });
const senderState = () => ({
  deviceFingerprint: "b".repeat(64), card: "public-code", peerFingerprint: fingerprint, bookmarkReady: true,
});
const senderPreview = (profileId, bookmarks) => ({
  reviewId: "pending-bookmarks", profileId, peerFingerprint: fingerprint, peerProfileId: peer,
  preview: { kind: "sendBookmarks", tree: { folders: [], bookmarks } },
});

it.each([
  "Choose at least one bookmark or folder and at most 128 items including parent folders",
  "Choose fewer bookmarks for this transfer",
  "Temporary request failure",
])("keeps the sender's choices and allows a smaller retry after %s", async failure => {
  const keep = bookmark("keep", "Keep this bookmark", 0);
  const omit = bookmark("omit", "Leave this bookmark out", 1);
  const { screen, requests } = await openSync(({ kind, profileId, bookmarkIds }) => {
    if (kind === "state") return senderState();
    if (kind === "bookmarkCatalog") return { revision: 7, tree: { folders: [], bookmarks: [keep, omit] } };
    if (kind === "previewBookmarkSend") {
      if (bookmarkIds.includes(omit.id)) throw Error(failure);
      return senderPreview(profileId, [keep]);
    }
    if (kind === "approve") return { kind: "send", transfer: "encrypted-subset" };
    return null;
  });
  (await screen.findByRole("button", { name: "Choose bookmarks to send" })).click();
  const first = await screen.findByRole("checkbox", { name: /Keep this bookmark/ });
  const second = screen.getByRole("checkbox", { name: /Leave this bookmark out/ });
  first.click();
  second.click();
  const review = screen.getByRole("button", { name: "Review bookmarks to send" });
  review.click();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(failure));
  expect(screen.getByRole("checkbox", { name: /Keep this bookmark/ })).toBe(first);
  expect(first.checked).toBe(true);
  expect(second.checked).toBe(true);
  expect(requests.some(request => request.kind === "approve")).toBe(false);

  second.click();
  review.click();
  const approve = await screen.findByRole("button", { name: "Approve bookmark transfer" });
  expect(approve.disabled).toBe(true);
  expect(screen.queryByText(omit.title)).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /Keep this bookmark/ })).toBeNull();
  expect(screen.getByText(keep.title).textContent).toBe(keep.title);
  expect(requests.filter(request => request.kind === "previewBookmarkSend")).toEqual([
    { kind: "previewBookmarkSend", profileId: source, expectedRevision: 7, bookmarkIds: ["keep", "omit"] },
    { kind: "previewBookmarkSend", profileId: source, expectedRevision: 7, bookmarkIds: ["keep"] },
  ]);
  screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." }).click();
  approve.click();
  expect((await screen.findByRole("textbox", { name: "Encrypted transfer code" })).value).toBe("encrypted-subset");
  expect(requests).toContainEqual({ kind: "approve", profileId: source, reviewId: "pending-bookmarks", fingerprint, confirmed: true });
});

it("requires a fresh catalog after a stale selection and clears preview on profile change or cancel", async () => {
  const outdated = bookmark("outdated", "Outdated bookmark", 0);
  const updated = bookmark("updated", "Updated bookmark", 0);
  let reads = 0;
  const { screen, requests } = await openSync(({ kind, profileId, expectedRevision }) => {
    if (kind === "state") return senderState();
    if (kind === "bookmarkCatalog") {
      reads++;
      return { revision: reads === 1 ? 7 : 8, tree: { folders: [], bookmarks: [reads === 1 ? outdated : updated] } };
    }
    if (kind === "previewBookmarkSend") {
      if (expectedRevision === 7) return Promise.reject("Browser sync changed; review the operation again");
      return senderPreview(profileId, [updated]);
    }
    return null;
  });
  const choose = await screen.findByRole("button", { name: "Choose bookmarks to send" });
  choose.click();
  (await screen.findByRole("checkbox", { name: /Outdated bookmark/ })).click();
  screen.getByRole("button", { name: "Review bookmarks to send" }).click();
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Bookmarks changed. Open the bookmark chooser again."));
  expect(screen.queryByRole("checkbox", { name: /Outdated bookmark/ })).toBeNull();

  choose.click();
  const fresh = await screen.findByRole("checkbox", { name: /Updated bookmark/ });
  expect(fresh.checked).toBe(false);
  fresh.click();
  screen.getByRole("button", { name: "Review bookmarks to send" }).click();
  const approve = await screen.findByRole("button", { name: "Approve bookmark transfer" });
  expect(approve.disabled).toBe(true);
  const pick = screen.getByRole("combobox", { name: "Browser profile" });
  fireEvent.change(pick, { target: { value: target } });
  await waitFor(() => expect(pick.disabled).toBe(false));
  expect(screen.queryByRole("button", { name: "Approve bookmark transfer" })).toBeNull();
  expect(requests).toContainEqual({ kind: "cancel", reviewId: "pending-bookmarks" });
  expect(requests).toContainEqual({
    kind: "previewBookmarkSend", profileId: source, expectedRevision: 8, bookmarkIds: ["updated"],
  });
  expect(requests).toContainEqual({ kind: "state", profileId: target });
  (await screen.findByRole("button", { name: "Choose bookmarks to send" })).click();
  (await screen.findByRole("checkbox", { name: /Updated bookmark/ })).click();
  screen.getByRole("button", { name: "Cancel" }).click();
  await waitFor(() => expect(screen.queryByRole("checkbox", { name: /Updated bookmark/ })).toBeNull());
  expect(requests.some(request => request.kind === "approve")).toBe(false);
});


it("requires a fresh selection and device confirmation after a bookmark approval expires", async () => {
  const outdated = bookmark("outdated", "Previously selected bookmark", 0);
  const updated = bookmark("updated", "Newly selected bookmark", 0);
  const confirmed = "I verified this complete fingerprint with the other device.";
  let catalogVersion = 7;
  const { screen, requests } = await openSync(({ kind, profileId, expectedRevision, reviewId }) => {
    if (kind === "state") return senderState();
    if (kind === "bookmarkCatalog") {
      return { revision: catalogVersion, tree: { folders: [], bookmarks: [catalogVersion === 7 ? outdated : updated] } };
    }
    if (kind === "previewBookmarkSend") {
      return { ...senderPreview(profileId, [expectedRevision === 7 ? outdated : updated]), reviewId: `review-${expectedRevision}` };
    }
    if (kind === "approve" && reviewId === "review-7") {
      catalogVersion = 8;
      return Promise.reject("Browser sync changed; review the operation again");
    }
    if (kind === "approve" && reviewId === "review-8") return { kind: "send", transfer: "fresh-encrypted-code" };
    return null;
  });
  const choose = await screen.findByRole("button", { name: "Choose bookmarks to send" });
  choose.click();
  (await screen.findByRole("checkbox", { name: /Previously selected bookmark/ })).click();
  screen.getByRole("button", { name: "Review bookmarks to send" }).click();

  const outdatedApproval = await screen.findByRole("button", { name: "Approve bookmark transfer" });
  expect(outdatedApproval.disabled).toBe(true);
  expect(screen.getAllByText(fingerprint).length).toBeGreaterThan(0);
  screen.getByRole("checkbox", { name: confirmed }).click();
  outdatedApproval.click();
  outdatedApproval.click();

  const reopen = "Bookmarks changed. Open the bookmark chooser again.";
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(reopen));
  expect(document.activeElement).toBe(choose);
  expect(screen.queryByRole("button", { name: "Approve bookmark transfer" })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: confirmed })).toBeNull();
  expect(screen.queryByText(outdated.title)).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Encrypted transfer code" })).toBeNull();
  fireEvent.click(outdatedApproval);
  expect(screen.getByRole("alert").textContent).toBe(reopen);
  expect(requests.filter(request => request.kind === "approve").map(({ reviewId }) => reviewId)).toEqual(["review-7"]);

  choose.click();
  const freshBookmark = await screen.findByRole("checkbox", { name: /Newly selected bookmark/ });
  expect(freshBookmark.checked).toBe(false);
  freshBookmark.click();
  screen.getByRole("button", { name: "Review bookmarks to send" }).click();
  const freshApproval = await screen.findByRole("button", { name: "Approve bookmark transfer" });
  const freshConfirmation = screen.getByRole("checkbox", { name: confirmed });
  expect(freshConfirmation.checked).toBe(false);
  expect(freshApproval.disabled).toBe(true);
  fireEvent.click(outdatedApproval);
  expect(requests.filter(request => request.kind === "approve")).toHaveLength(1);
  freshConfirmation.click();
  freshApproval.click();
  expect((await screen.findByRole("textbox", { name: "Encrypted transfer code" })).value).toBe("fresh-encrypted-code");
  expect(requests.filter(request => request.kind === "approve")).toEqual(["review-7", "review-8"].map(reviewId => ({
    kind: "approve", profileId: source, reviewId, fingerprint, confirmed: true,
  })));
  expect(requests.filter(request => request.kind === "previewBookmarkSend")).toEqual([
    { kind: "previewBookmarkSend", profileId: source, expectedRevision: 7, bookmarkIds: ["outdated"] },
    { kind: "previewBookmarkSend", profileId: source, expectedRevision: 8, bookmarkIds: ["updated"] },
  ]);
  expect(requests.filter(request => request.kind === "cancel")).toHaveLength(0);
});

it("rehearses changing the same bookmark after preview without changing the sender on failure", async () => {
  const sourceItem = { ...bookmark("stable", "QA-1256-before", 0), url: "https://bookmark.invalid/1256" };
  let library = { revision: 3, folders: [], bookmarks: [sourceItem] };
  const { requests } = await openSync(({ kind, profileId, expectedRevision, reviewId }) => {
    if (kind === "state") return senderState();
    if (kind === "bookmarkCatalog") return { revision: library.revision, tree: library };
    if (kind === "previewBookmarkSend") {
      expect(expectedRevision).toBe(library.revision);
      return { ...senderPreview(profileId, library.bookmarks), reviewId: String(expectedRevision) };
    }
    if (kind === "approve") {
      if (reviewId !== String(library.revision)) throw Error("Browser sync changed; review the operation again");
      return { kind: "send", transfer: "synthetic-transfer" };
    }
    throw Error("Unexpected request");
  });
  const receive = vi.fn();
  const result = await checkBookmarkRetry({
    t: text => text, peerFingerprint: fingerprint, read: () => structuredClone(library),
    replace(revision, entry) {
      expect(revision).toBe(library.revision);
      library = { ...library, revision: revision + 1, bookmarks: [entry] };
      return structuredClone(library);
    },
    receive,
  });
  expect(result).toEqual({ staleRejected: true, sourceIntact: true, freshApproved: true });
  expect(receive).toHaveBeenCalledTimes(1);
  expect(receive).toHaveBeenCalledWith("synthetic-transfer", "stable", "QA-1256-after");
  expect(requests.filter(r => r.kind === "approve").map(r => r.reviewId)).toEqual(["3", "4"]);
});

it("blocks the normal sync route in private browser windows", async () => {
  const { requests } = await openSync(() => null, true);
  expect(requests).toEqual([]);
});

it("reviews device-wide identity recovery, permits cancellation and only rebuilds after confirmation", async () => {
  let sequence = 0;
  let recovered = false;
  const { screen, requests } = await openSync(({ kind, profileId }) => {
    if (kind === "state") {
      return recovered
        ? { card: "new-public-code", deviceFingerprint: fingerprint }
        : { identityRecovery: "keyUnreadable", canReviewRecovery: profileId === source };
    }
    if (kind === "previewRecovery") return { profileId, reviewId: `recovery-${++sequence}`, affectedProfileCount: 2 };
    if (kind === "approveRecovery") {
      recovered = true;
      return { kind: "identityRecovered" };
    }
    return null;
  });
  await screen.findByText("Windows could not read this browser sync identity.");
  expect(screen.queryByRole("textbox", { name: "Public pairing code" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Review sync recovery" }));
  const approve = await screen.findByRole("button", { name: "Rebuild sync identity" });
  expect(approve.disabled).toBe(true);
  expect(screen.getByText("This affects all browser profiles on this device. Older transfer codes cannot be recovered.")).toBeTruthy();
  expect(screen.getByText("Browser profiles with saved sync information · 2")).toBeTruthy();
  expect(screen.getByText("Your bookmarks, settings, tabs and website data are kept.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(requests).toContainEqual({ kind: "cancel", reviewId: "recovery-1" }));
  expect(requests.some(request => request.kind === "approveRecovery")).toBe(false);

  const pick = screen.getByRole("combobox", { name: "Browser profile" });
  await waitFor(() => expect(pick.disabled).toBe(false));
  fireEvent.change(pick, { target: { value: target } });
  await screen.findByText("Select this window's active browser profile to review recovery.");
  expect(screen.queryByRole("button", { name: "Review sync recovery" })).toBeNull();
  await waitFor(() => expect(pick.disabled).toBe(false));
  fireEvent.change(pick, { target: { value: source } });
  const review = await screen.findByRole("button", { name: "Review sync recovery" });
  await waitFor(() => expect(pick.disabled).toBe(false));
  fireEvent.click(review);
  const confirmed = await screen.findByRole("checkbox", {
    name: "I understand that all browser sync pairings on this device must be set up again.",
  });
  confirmed.click();
  fireEvent.click(screen.getByRole("button", { name: "Rebuild sync identity" }));
  expect((await screen.findByRole("textbox", { name: "Public pairing code" })).value).toBe("new-public-code");
  expect(screen.getByRole("status").textContent).toBe("Browser sync identity rebuilt. Pair your devices again.");
  expect(requests.filter(request => request.kind === "approveRecovery")).toEqual([
    { kind: "approveRecovery", profileId: source, reviewId: "recovery-2", confirmed: true },
  ]);
});

it("revokes a local pairing when the peer is unavailable, after explicit local fingerprint review", async () => {
  const { screen, requests } = await openSync(({ kind, profileId }) => {
    if (kind === "state")
      return {
        deviceFingerprint: "b".repeat(64),
        card: "public-code",
        peerFingerprint: fingerprint,
      };
    if (kind === "previewRevoke")
      return {
        reviewId: "revoke-local",
        profileId,
        peerFingerprint: fingerprint,
        peerProfileId: peer,
        preview: { kind: "revoke" },
      };
    if (kind === "approve") return { kind: "revoke" };
    return null;
  });
  const review = await screen.findByRole("button", { name: "Review revocation" });
  fireEvent.click(review);
  const approve = await screen.findByRole("button", { name: "Revoke pairing" });
  expect(approve.disabled).toBe(true);
  expect(
    screen.queryByText("I verified this complete fingerprint with the other device."),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(requests).toContainEqual({ kind: "cancel", reviewId: "revoke-local" }),
  );
  expect(requests.some((request) => request.kind === "approve")).toBe(false);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Revoke pairing" })).toBeNull());
  fireEvent.click(review);
  const confirm = await screen.findByRole("checkbox", {
    name: "I reviewed the displayed fingerprint and want to revoke this pairing on this device.",
  });
  confirm.click();
  fireEvent.click(screen.getByRole("button", { name: "Revoke pairing" }));
  await waitFor(() =>
    expect(requests).toContainEqual({
      kind: "approve",
      profileId: source,
      reviewId: "revoke-local",
      fingerprint,
      confirmed: true,
    }),
  );
});

it("reviews only checked updates and restorations, leaving conflicting links disabled", async () => {
  const { screen, requests } = await openSync(({ kind }) => {
    if (kind === "state") return senderState();
    if (kind === "previewReceive") return {
      reviewId: "changes", profileId: source, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: {
        kind: "receiveBookmarks",
        tree: { folders: [], bookmarks: [
          bookmark("edited", "Updated", 0), bookmark("deleted", "Deleted", 1),
          bookmark("conflict", "Diverged", 2), bookmark("fresh", "New entry", 3),
        ] },
        selectionExclusions: [{ id: "conflict", reason: "changedOnBothDevices" }],
        linkChanges: {
          edited: { kind: "update", previousTitle: "Earlier", title: "Updated" },
          deleted: { kind: "restore" },
        },
      },
    };
    if (kind === "approve") return { kind: "receiveBookmarks" };
    return null;
  });
  const transfer = await screen.findByRole("textbox", { name: "Received encrypted transfer code" });
  fireEvent.input(transfer, { target: { value: "encrypted-bookmarks" } });
  fireEvent.click(screen.getByRole("button", { name: "Review received settings" }));
  const tree = within(await screen.findByRole("group", { name: "Select bookmarks and folders" }));
  expect(tree.getByText(/Earlier → Updated/)).toBeTruthy();
  expect(tree.getByRole("checkbox", { name: /Diverged/ }).disabled).toBe(true);
  expect(tree.getByRole("checkbox", { name: /Restore a locally deleted bookmark/ }).checked).toBe(false);
  const approve = screen.getByRole("button", { name: "Approve selected bookmark changes" });
  tree.getByRole("checkbox", { name: /Updated/ }).click();
  tree.getByRole("checkbox", { name: /New entry/ }).click();
  expect(approve.disabled).toBe(true);
  screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." }).click();
  approve.click();
  expect(await screen.findByText("Selected bookmark changes applied")).toBeTruthy();
  expect(requests).toContainEqual({
    kind: "approve", profileId: source, reviewId: "changes", fingerprint, confirmed: true,
    bookmarkIds: ["edited", "fresh"], reviewedChanges: ["edited"],
  });
});

it("requires every selected conflict to be resolved and clears choices on deselection", async () => {
  const { screen, requests } = await openSync(({ kind }) => {
    if (kind === "state") return senderState();
    if (kind === "previewReceive") return {
      reviewId: "conflicts", profileId: source, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: {
        kind: "receiveBookmarks",
        tree: { folders: [], bookmarks: [bookmark("item", "Incoming title", 0)] },
        linkChanges: { item: {
          kind: "update", titleConflict: true, urlConflict: true,
          destination: { previous: ["Personal", "Guides"], incoming: [] },
          previousTitle: "Earlier title", title: "Incoming title",
          previousUrl: "https://local.test/", url: "https://example.test/",
        } },
      },
    };
    if (kind === "approve") return { kind: "receiveBookmarks" };
    return null;
  });
  fireEvent.input(await screen.findByRole("textbox", { name: "Received encrypted transfer code" }), { target: { value: "conflict" } });
  fireEvent.click(screen.getByRole("button", { name: "Review received settings" }));
  const tree = within(await screen.findByRole("group", { name: "Select bookmarks and folders" }));
  const place = tree.getByRole("combobox", { name: /Incoming title · Bookmark location/ });
  expect(tree.getByText(/Personal › Guides/)).toBeTruthy();
  expect(tree.getByText(/Bookmarks root/)).toBeTruthy();
  const title = tree.getByRole("combobox", { name: /Incoming title · Title/ });
  const url = tree.getByRole("combobox", { name: /Incoming title · URL/ });
  const check = tree.getByRole("checkbox", { name: /Incoming title/ });
  const approve = screen.getByRole("button", { name: "Approve selected bookmark changes" });
  screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." }).click();
  expect(title.disabled).toBe(true);
  check.click();
  expect(title.disabled).toBe(false);
  fireEvent.change(title, { target: { value: "incoming" } });
  expect(approve.disabled).toBe(true);
  check.click();
  check.click();
  expect(title.value).toBe("");
  fireEvent.change(url, { target: { value: "incoming" } });
  expect(approve.disabled).toBe(true);
  fireEvent.change(title, { target: { value: "local" } });
  expect(approve.disabled).toBe(true);
  fireEvent.change(place, { target: { value: "incoming" } });
  expect(approve.disabled).toBe(false);
  approve.click();
  expect(await screen.findByText("Selected bookmark changes applied")).toBeTruthy();
  expect(requests).toContainEqual({
    kind: "approve", profileId: source, reviewId: "conflicts", fingerprint, confirmed: true,
    bookmarkIds: ["item"], reviewedChanges: ["item"], conflictChoices: { item: { title: "local", url: "incoming", destination: "incoming" } },
  });
});

it("only saves versions by choice and requires reviewed entries to restore a local version", async () => {
  const { screen, requests } = await openSync(({ kind }) => {
    if (kind === "state") return { ...senderState(), bookmarkHistory: [{ id: "saved", created: 1700000000, count: 1 }] };
    if (kind === "previewBookmarkHistory" || kind === "previewReceive") return {
      reviewId: kind, profileId: source, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: { kind: "receiveBookmarks", restoring: kind === "previewBookmarkHistory",
        linkChanges: kind === "previewBookmarkHistory"
          ? { item: { kind: "update", titleConflict: true, previousTitle: "New guide", title: "Guide" } } : {},
        tree: { folders: [], bookmarks: [bookmark("item", "Guide", 0)] } },
    };
    if (kind === "approve") return { kind: "receiveBookmarks" };
    return null;
  });
  fireEvent.input(await screen.findByRole("textbox", { name: "Received encrypted transfer code" }), { target: { value: "code" } });
  screen.getByRole("button", { name: "Review received settings" }).click();
  const keep = await screen.findByRole("checkbox", { name: /Save a local version/ });
  expect(keep.checked).toBe(false);
  keep.click();
  screen.getByRole("checkbox", { name: /Guide/ }).click();
  screen.getByRole("checkbox", { name: /I verified/ }).click();
  screen.getByRole("button", { name: "Approve and add bookmarks" }).click();
  await screen.findByText("Browser bookmarks added");
  expect(requests).toContainEqual(expect.objectContaining({ kind: "approve", keepVersion: true }));
  screen.getByRole("button", { name: "Preview bookmark version" }).click();
  const restore = await screen.findByRole("button", { name: "Restore selected bookmarks" });
  expect(requests).toContainEqual({ kind: "previewBookmarkHistory", profileId: source, snapshot: "saved" });
  expect(screen.queryByRole("checkbox", { name: /Save a local version/ })).toBeNull();
  screen.getByRole("checkbox", { name: /I verified/ }).click();
  expect(restore.disabled).toBe(true);
  screen.getByRole("checkbox", { name: /Guide/ }).click();
  expect(restore.disabled).toBe(true);
  expect(screen.getByText("Saved version · Guide")).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox", { name: "Guide · Title" }), { target: { value: "incoming" } });
  restore.click();
  await screen.findByText("Bookmark version restored");
  expect(requests).toContainEqual(expect.objectContaining({ kind: "approve", reviewId: "previewBookmarkHistory", bookmarkIds: ["item"] }));
});

it("shows local settings versions and discards the previous review when switching versions", async () => {
  const { screen, requests } = await openSync(({ kind, snapshot }) => {
    if (kind === "state") return { ...senderState(), settingHistory: [
      { id: "first", created: 1700000000, count: 1 }, { id: "second", created: 1690000000, count: 1 },
    ] };
    if (kind === "previewSettingHistory" || kind === "previewReceive") return {
      profileId: source, reviewId: snapshot ?? "inbound", peerFingerprint: fingerprint, peerProfileId: peer,
      preview: { kind: "receive", restoring: Boolean(snapshot), changes: [{ field: "userAgent", current: "Before", value: "After" }] },
    };
    if (kind === "approve") return { kind: "receive", changed: true };
    return null;
  });
  const versions = await screen.findByRole("combobox", { name: "Local settings versions" });
  screen.getByRole("button", { name: "Review received settings" }).click();
  const keep = await screen.findByRole("checkbox", { name: "Save the received settings as a local version" });
  expect(keep.checked).toBe(false);
  const preview = screen.getByRole("button", { name: "Preview settings version" });
  preview.click();
  const approve = await screen.findByRole("button", { name: "Restore reviewed settings" });
  expect(approve.disabled).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /Save the received/ })).toBeNull();
  fireEvent.change(versions, { target: { value: "second" } });
  await waitFor(() => {
    expect(approve.isConnected).toBe(false);
    expect(screen.getByRole("combobox", { name: "Browser profile" }).disabled).toBe(false);
  });
  expect(requests).toContainEqual({ kind: "cancel", reviewId: "first" });
  preview.click();
  const next = await screen.findByRole("button", { name: "Restore reviewed settings" });
  screen.getByRole("checkbox", { name: /I verified/ }).click();
  next.click();
  await waitFor(() => expect(requests).toContainEqual(expect.objectContaining({ kind: "approve", reviewId: "second" })));
});

it("requires a separate folder name decision while keeping blocked descendants out", async () => {
  const { screen, requests } = await openSync(({ kind, profileId }) => {
    if (kind === "state") return { deviceFingerprint: "b".repeat(64), card: "public-code", peerFingerprint: fingerprint };
    if (kind === "previewReceive") return {
      reviewId: "names", profileId, peerFingerprint: fingerprint, peerProfileId: peer,
      preview: {
        kind: "receiveBookmarks",
        tree: { folders: [{ id: "a", title: "Remote", parentId: null }, { id: "b", title: "Blocked", parentId: "a" }], bookmarks: [] },
        selectionExclusions: [{ id: "b", reason: "incompatibleFolder" }],
        linkChanges: { a: { kind: "folderTitle", previousTitle: "Original", title: "Remote" } },
      },
    };
    if (kind === "approve") return { kind: "receiveBookmarks" };
    return null;
  });
  fireEvent.input(await screen.findByRole("textbox", { name: "Received encrypted transfer code" }), { target: { value: "synthetic" } });
  screen.getByRole("button", { name: "Review received settings" }).click();
  const tree = within(await screen.findByRole("group", { name: "Select bookmarks and folders" }));
  expect(tree.getByRole("checkbox", { name: /Blocked/ }).disabled).toBe(true);
  tree.getByRole("checkbox", { name: /Remote/ }).click();
  screen.getByRole("checkbox", { name: "I verified this complete fingerprint with the other device." }).click();
  const approve = screen.getByRole("button", { name: "Approve selected bookmark changes" });
  expect(approve.disabled).toBe(true);
  fireEvent.change(tree.getByRole("combobox"), { target: { value: "incoming" } });
  approve.click();
  await screen.findByText("Selected bookmark changes applied");
  expect(requests).toContainEqual(expect.objectContaining({
    bookmarkIds: ["a"], reviewedChanges: ["a"], conflictChoices: { a: { title: "incoming" } },
  }));
});
