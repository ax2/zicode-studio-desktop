import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NovelDraftPanel } from "./NovelDraftPanel";
import { NovelDraftReview } from "./NovelDraftReview";
import type { CharacterRequest } from "./useCharacterRecords";
import { type Invoke, AssetLibrary as VisualAssetsApp } from "./AssetLibrary";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);

it("uses a pinned Notes excerpt and keeps unsaved author edits when approving a draft", async () => {
  const evidence = {
    workspaceId: "workspace",
    notebookId: "book",
    chapterId: "chapter",
    chapterTitle: "第一章",
    revision: "sha256:chapter-revision",
    line: 2,
    quote: "绘光守在桥头。",
  };
  let draftId = "";
  let approved = false;
  const actions: Record<string, unknown>[] = [];
  const invoke = vi.fn<Invoke>(async (_command, input) => {
    const request = input.request as {
      kind: string;
      sceneId?: string;
      libraryId?: string;
      action?: Record<string, unknown>;
    };
    if (request.kind === "list")
      return {
        libraryId: "library",
        page: { assets: [], next: null },
        charactersAvailable: true,
        hasCharacters: true,
      };
    const action = request.action;
    if (request.kind === "characters" && action) {
      if (action.kind === "list") return { entries: [{ id: "role", name: "绘光" }], next: null };
      if (action.kind === "referenceSets" || action.kind === "recipes")
        return { entries: [], next: null };
      if (action.kind === "revisions")
        return {
          entries: approved
            ? [{ version: 2, text: "守桥人", manuscript: evidence }]
            : [{ version: 1, text: "原角色设定" }],
          next: null,
        };
    }
    if (request.kind === "novelDrafts" && action) {
      expect(request.sceneId).toBe("writing");
      expect(request.libraryId).toBe("library");
      expect(input.workspaceId).toBe("workspace");
      actions.push(action);
      if (action.kind === "list")
        return {
          entries: draftId
            ? [
                {
                  id: draftId,
                  facet: "identity",
                  baseVersion: 1,
                  approvedVersion: approved ? 2 : null,
                  evidence,
                  text: "守桥人",
                },
              ]
            : [],
          next: null,
        };
      if (action.kind === "notebooks") return { notebooks: [{ id: "book", title: "小说" }] };
      if (action.kind === "chapters")
        return {
          chapters: [{ id: "chapter", title: "第一章", revision: evidence.revision }],
          more: false,
        };
      if (action.kind === "preview") return { baseVersion: 1, excerpts: [evidence] };
      if (action.kind === "save") {
        const proposal = action.proposal as { draftId: string };
        draftId = proposal.draftId;
        expect(proposal).toMatchObject({
          characterId: "role",
          evidence,
          baseVersion: 1,
          text: "守桥人",
        });
        return { id: draftId };
      }
      if (action.kind === "approve") {
        expect(action.id).toBe(draftId);
        approved = true;
        return { version: 2 };
      }
    }
    return { job: null };
  });

  render(<VisualAssetsApp invoke={invoke} workspaceId="workspace" sceneId="writing" />);
  fireEvent.click(await screen.findByRole("button", { name: "Characters" }));
  await screen.findByRole("option", { name: "绘光" });
  fireEvent.change(screen.getByRole("combobox", { name: "Choose character" }), {
    target: { value: "role" },
  });
  const editor = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Identity" });
  await waitFor(() => expect(editor.value).toBe("原角色设定"));
  fireEvent.change(editor, { target: { value: "尚未保存的作者文字" } });
  expect(actions).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Manuscript character drafts" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose chapter from Notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load chapters" }));
  fireEvent.click(await screen.findByRole("button", { name: "Find chapter excerpts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Use this excerpt" }));
  expect(actions).toContainEqual({
    kind: "preview",
    characterId: "role",
    facet: "identity",
    notebookId: "book",
    chapterId: "chapter",
    revision: evidence.revision,
    phrase: "绘光",
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Proposed character text" }), {
    target: { value: "守桥人" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save character draft" }));
  const pending = await screen.findByText(/Pending approval/);
  expect(approved).toBe(false);
  fireEvent.click(pending);
  fireEvent.click(screen.getByRole("button", { name: "Approve as character version" }));
  await screen.findByText(/Approved version 2/);
  await screen.findByRole("button", { name: "Load latest version into editor" });
  expect(editor.value).toBe("尚未保存的作者文字");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save new version" }).disabled).toBe(
    true,
  );
});

it("reviews loaded chapters and prepares a separate draft pinned to the latest revision", async () => {
  const previous = {
    workspaceId: "workspace",
    notebookId: "book",
    chapterId: "bridge",
    chapterTitle: "桥头",
    revision: "sha256:old",
    line: 2,
    quote: "绘光守桥。",
  };
  const latest = { id: "bridge", title: "雨中的桥头", revision: "sha256:new" };
  const excerpt = {
    ...previous,
    chapterTitle: latest.title,
    revision: latest.revision,
    quote: "绘光等雨停。",
  };
  const drafts = [
    { id: "changed", evidence: previous },
    { id: "missing", evidence: { ...previous, chapterId: "market", chapterTitle: "市集" } },
  ].map((entry) => ({
    ...entry,
    facet: "identity",
    text: "旧草案",
    baseVersion: 1,
    approvedVersion: null,
  }));
  const request = vi.fn<CharacterRequest>(async (action) => {
    if (action.kind === "list") return { entries: drafts, next: null };
    if (action.kind === "review")
      return {
        entries: [
          { id: "changed", latest, chapterChanged: true, baseChanged: true },
          { id: "missing", latest: null, chapterChanged: false, baseChanged: false },
        ],
      };
    if (action.kind === "preview") return { baseVersion: 2, excerpts: [excerpt] };
    if (action.kind === "save") return { id: "new" };
    throw new Error("Unexpected action");
  });
  const approved = vi.fn();
  render(
    <NovelDraftPanel
      characterId="role"
      characterName="绘光"
      request={request}
      disabled={false}
      onApproved={approved}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Manuscript character drafts" }));
  const check = await screen.findByRole("button", { name: "Check loaded chapters for changes" });
  expect(request.mock.calls.map(([action]) => action.kind)).toEqual(["list"]);
  fireEvent.click(check);
  const changed = await screen.findByText(/桥头.*Review needed/);
  expect(request).toHaveBeenCalledWith({
    kind: "review",
    characterId: "role",
    draftIds: ["changed", "missing"],
  });
  expect(screen.getByText(/市集.*Review needed/)).toBeTruthy();
  const card = changed.closest("details");
  if (!card) throw new Error("Missing draft details");
  fireEvent.click(changed);
  const entry = within(card);
  expect(
    entry.getByRole<HTMLButtonElement>("button", { name: "Approve as character version" }).disabled,
  ).toBe(true);
  fireEvent.click(entry.getByRole("button", { name: "Prepare draft from current chapter" }));
  fireEvent.click(entry.getByRole("button", { name: "Find chapter excerpts" }));
  expect(request).toHaveBeenCalledWith({
    kind: "preview",
    characterId: "role",
    facet: "identity",
    notebookId: "book",
    chapterId: "bridge",
    revision: latest.revision,
    phrase: "绘光",
  });
  fireEvent.click(await entry.findByRole("button", { name: "Use this excerpt" }));
  fireEvent.click(entry.getByRole("button", { name: "Save character draft" }));
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith({
      kind: "save",
      proposal: expect.objectContaining({
        draftId: expect.any(String),
        baseVersion: 2,
        evidence: excerpt,
        text: excerpt.quote,
      }),
    }),
  );
  expect(approved).not.toHaveBeenCalled();
});

it.each([
  {
    reason: "chapter_changed",
    latest: { id: "chapter", title: "Revised chapter", revision: "sha256:new" },
    chapterChanged: true,
    baseChanged: false,
    message: "The chapter changed. Prepare a draft from the new revision.",
  },
  {
    reason: "character_revision_changed",
    latest: { id: "chapter", title: "Original chapter", revision: "sha256:old" },
    chapterChanged: false,
    baseChanged: true,
    message: "The character version changed. Review it before preparing a new draft.",
  },
  {
    reason: "chapter_unavailable",
    latest: null,
    chapterChanged: false,
    baseChanged: false,
    message: "The cited chapter is unavailable.",
  },
])("opens the affected local draft for review after $reason rejects approval", async ({
  reason, latest, chapterChanged, baseChanged, message,
}) => {
  const draft = {
    id: "affected",
    facet: "identity",
    baseVersion: 1,
    approvedVersion: null,
    text: "Original reviewed character draft",
    evidence: {
      workspaceId: "workspace", notebookId: "book", chapterId: "chapter",
      chapterTitle: "Original chapter", revision: "sha256:old",
      line: 2, quote: "The traveler guarded the bridge.",
    },
  };
  const other = {
    ...draft,
    id: "unrelated",
    evidence: { ...draft.evidence, chapterId: "other", chapterTitle: "Unrelated chapter" },
  };
  const request = vi.fn<CharacterRequest>(async (action) => {
    if (action.kind === "list") return { entries: [draft, other], next: null };
    if (action.kind === "approve") throw new Error(`visual_assets_${reason}`);
    if (action.kind === "review") return {
      entries: [{ id: draft.id, latest, chapterChanged, baseChanged }],
    };
    throw new Error("Unexpected action");
  });
  const approved = vi.fn();
  render(<NovelDraftPanel characterId="role" characterName="Traveler" request={request} disabled={false} onApproved={approved} />);
  fireEvent.click(screen.getByRole("button", { name: "Manuscript character drafts" }));
  const summary = await screen.findByText(/Original chapter.*Pending approval/);
  const draftCard = summary.closest("details");
  if (!draftCard) throw new Error("Missing draft details");
  fireEvent.click(summary);
  const card = within(draftCard);
  const approve = card.getByRole<HTMLButtonElement>("button", { name: "Approve as character version" });
  fireEvent.click(approve);

  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(message);
  await screen.findByText(/Original chapter.*Review needed/);
  expect(approve.disabled).toBe(true);
  expect(card.getByText(draft.text)).toBeTruthy();
  expect(card.getByText(draft.evidence.quote, { exact: false })).toBeTruthy();
  expect(screen.getByText(/Unrelated chapter.*Pending approval/).textContent).not.toContain("Review needed");
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    { kind: "list", characterId: "role", before: undefined },
    { kind: "approve", id: draft.id },
    { kind: "review", characterId: "role", draftIds: [draft.id] },
  ]);
  expect(approved).not.toHaveBeenCalled();

  if (latest) {
    fireEvent.click(card.getByRole("button", { name: "Prepare draft from current chapter" }));
    expect(card.getByText(latest.title, { selector: "div.ui-card > p" })).toBeTruthy();
  } else {
    expect(card.queryByRole("button", { name: "Prepare draft from current chapter" })).toBeNull();
  }
});

it("invalidates an open chapter editor after a later chapter check without losing author text", async () => {
  const evidence = { workspaceId: "workspace", notebookId: "book", chapterId: "chapter", chapterTitle: "Old chapter", revision: "v1", line: 1, quote: "old text" };
  const draft = { id: "draft", facet: "identity", baseVersion: 1, approvedVersion: null, evidence, text: "Saved original" };
  let revision = "v2";
  const request = vi.fn<CharacterRequest>(async (action) => {
    if (action.kind === "list") return { entries: [draft], next: null };
    if (action.kind === "review") return { entries: [{ id: draft.id, latest: { id: "chapter", title: "Updated chapter", revision }, chapterChanged: true, baseChanged: false }] };
    if (action.kind === "preview") return { baseVersion: 1, excerpts: [{ ...evidence, revision, quote: "new evidence" }] };
    throw new Error("Unexpected action");
  });
  render(<NovelDraftPanel characterId="role" characterName="Traveler" request={request} disabled={false} onApproved={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Manuscript character drafts" }));
  const check = await screen.findByRole("button", { name: "Check loaded chapters for changes" });
  fireEvent.click(check);
  const summary = await screen.findByText(/Old chapter.*Review needed/);
  fireEvent.click(summary);
  const card = within(summary.closest("details") as HTMLElement);
  fireEvent.click(card.getByRole("button", { name: "Prepare draft from current chapter" }));
  fireEvent.click(card.getByRole("button", { name: "Find chapter excerpts" }));
  fireEvent.click(await card.findByRole("button", { name: "Use this excerpt" }));
  const editor = card.getByRole<HTMLTextAreaElement>("textbox", { name: "Proposed character text" });
  fireEvent.change(editor, { target: { value: "Unsaved author work" } });
  fireEvent.click(check);
  await waitFor(() => expect(request.mock.calls.filter(([action]) => action.kind === "review")).toHaveLength(2));
  expect(card.getByRole<HTMLButtonElement>("button", { name: "Save character draft" }).disabled).toBe(false);
  expect(editor.value).toBe("Unsaved author work");
  revision = "v3";
  fireEvent.click(check);
  await waitFor(() => expect(request.mock.calls.filter(([action]) => action.kind === "review")).toHaveLength(3));
  await waitFor(() => expect(card.getByText("The chapter changed. Reload it and review its evidence again.")).toBeTruthy());
  expect(editor.value).toBe("Unsaved author work");
  expect(card.getByRole<HTMLButtonElement>("button", { name: "Save character draft" }).disabled).toBe(true);
  expect(card.getByRole<HTMLButtonElement>("button", { name: "Find chapter excerpts" }).disabled).toBe(true);
  expect(card.getByRole<HTMLButtonElement>("button", { name: "Choose a model" }).closest("fieldset")?.disabled).toBe(true);
  const savedBefore = request.mock.calls.filter(([action]) => action.kind === "save").length;
  const form = editor.closest("form");
  if (!form) throw new Error("Missing author form");
  fireEvent.submit(form);
  expect(request.mock.calls.filter(([action]) => action.kind === "save")).toHaveLength(savedBefore);
  fireEvent.click(card.getByRole("button", { name: "Close current chapter editor" }));
  fireEvent.click(card.getByRole("button", { name: "Prepare draft from current chapter" }));
  fireEvent.click(card.getByRole("button", { name: "Find chapter excerpts" }));
  await waitFor(() => expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "preview", revision: "v3" })));
});
it("keeps a known stale chapter disabled if review results are cleared", async () => {
  const v2 = { id: "chapter", title: "Chapter", revision: "v2" };
  const v3 = { ...v2, revision: "v3" };
  const request = vi.fn<CharacterRequest>(async () => ({}));
  const props = { notebookId: "book", facet: "identity" as const, characterId: "role", characterName: "Traveler", request, disabled: false, onSaved: vi.fn() };
  const check = { id: "draft", latest: v2, chapterChanged: true, baseChanged: false };
  const view = render(<NovelDraftReview {...props} check={check} />);
  fireEvent.click(screen.getByRole("button", { name: "Prepare draft from current chapter" }));
  view.rerender(<NovelDraftReview {...props} check={{ ...check, latest: v3 }} />);
  await screen.findByText("The chapter changed. Reload it and review its evidence again.");
  view.rerender(<NovelDraftReview {...props} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find chapter excerpts" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Close current chapter editor" }));
  view.rerender(<NovelDraftReview {...props} check={{ ...check, latest: v3 }} />);
  fireEvent.click(screen.getByRole("button", { name: "Prepare draft from current chapter" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Find chapter excerpts" }).disabled).toBe(false);
});