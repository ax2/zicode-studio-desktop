import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArchivedSuggestion, NovelModelHistory } from "./NovelModelHistory";
import { NovelModelPlan } from "./NovelModelPlan";
import type { CharacterRequest } from "./useCharacterRecords";

vi.mock("@zicode/studio-sdk", async (load) => ({ ...await load<typeof import("@zicode/studio-sdk")>(), t: (value: string) => value }));
afterEach(cleanup);
const evidence = {
  workspaceId: "fixture",
  notebookId: "book",
  chapterId: "chapter",
  chapterTitle: "The bridge",
  revision: "revision-one",
  line: 2,
  quote: "A blue coat.",
};
const choice = {
  provider: "fixture",
  model: "local",
  name: "Fixture",
  endpoint: "http://localhost",
};
const plan = {
  model: choice,
  evidence,
  prompt: "Complete fictional request",
  digest: "digest",
  promptBytes: 23,
  maxPromptBytes: 32768,
  maxOutputTokens: 2048,
  timeoutSeconds: 120,
};
it("requires selection and one explicit send for the reviewed plan", async () => {
  const request = vi.fn<CharacterRequest>(async (action) =>
    action.kind === "modelCatalog"
      ? { models: [choice] }
      : action.kind === "modelPreview"
        ? plan
        : {},
  );
  render(
    <NovelModelPlan
      request={request}
      characterId="role"
      facet="identity"
      baseVersion={1}
      evidence={evidence}
      disabled={false}
    />,
  );
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "0" } });
  fireEvent.click(screen.getByRole("button", { name: "Review the complete model request" }));
  expect(await screen.findByText(plan.prompt)).toBeTruthy();
  expect(request.mock.calls.map(([action]) => action.kind)).toEqual([
    "modelCatalog",
    "modelPreview",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Authorize and send this request once" }));
  await screen.findByText(/Request submitted/);
  expect(request).toHaveBeenLastCalledWith({
    kind: "modelJob",
    action: {
      kind: "submit",
      id: expect.any(String),
      digest: "digest",
      confirmed: true,
      input: {
        characterId: "role",
        facet: "identity",
        baseVersion: 1,
        evidence,
        provider: "fixture",
        model: "local",
      },
    },
  });
  expect(screen.queryByRole("button", { name: "Authorize and send this request once" })).toBeNull();
});

it("recovers a finished job, preserves its suggestion, and reports a changed base without approving", async () => {
  const onSaved = vi.fn();
  const kinds: string[] = [];
  let conflict = true;
  const request = vi.fn<CharacterRequest>(async (req) => {
    const action = req.action as { kind: string; selection?: { text: string } };
    kinds.push(action.kind);
    if (action.kind === "history")
      return {
        entries: [
          { id: "job", plan, state: "ready", result: { text: "Blue coat" }, archivedDraftId: null },
        ],
        next: null,
      };
    expect(action.selection).toMatchObject({ text: "Blue linen coat", jobId: "job" });
    if (conflict) throw new Error("visual_assets_character_revision_changed");
    return { id: "draft" };
  });
  render(
    <NovelModelHistory request={request} characterId="role" onSaved={onSaved} disabled={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByText(/The bridge · local/));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Blue linen coat" } });
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  await screen.findByRole("alert");
  expect(screen.getByText("Blue coat")).toBeTruthy();
  expect(onSaved).not.toHaveBeenCalled();
  conflict = false;
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  expect(kinds).toEqual(["history", "adopt", "adopt", "history"]);
});

it("reads archived evidence without a model job or chapter access", async () => {
  const request = vi.fn<CharacterRequest>(async () => ({
    source: { plan, result: { text: "Archived original" } },
  }));
  render(<ArchivedSuggestion id="restored" request={request} disabled={false} />);
  expect(request).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "View archived model source" }));
  await screen.findByText("Archived original");
  expect(request.mock.calls).toEqual([[{ kind: "modelSource", id: "restored" }]]);
});

it("keeps unsaved author edits when model tasks are collapsed and reopened", async () => {
  const request = vi.fn<CharacterRequest>(async () => ({
    entries: [
      { id: "job", plan, state: "ready", result: { text: "Blue coat" }, archivedDraftId: null },
    ],
    next: null,
  }));
  render(
    <NovelModelHistory characterId="role" request={request} onSaved={vi.fn()} disabled={false} />,
  );
  const toggle = screen.getByRole("button", { name: "Saved model tasks" });
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByText(/The bridge · local/));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Author's revised coat" } });
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(((await screen.findByRole("textbox")) as HTMLTextAreaElement).value).toBe(
    "Author's revised coat",
  );
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh model tasks" }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Author's revised coat");
});

it("only offers cancellation for a task active in this Studio process and never resends it", async () => {
  const kinds: string[] = [];
  const request = vi.fn<CharacterRequest>(async (req) => {
    const action = req.action as { kind: string };
    kinds.push(action.kind);
    if (action.kind === "history")
      return {
        entries: [{ id: "job", plan, state: "unknown", result: null, archivedDraftId: null }],
        next: null,
      };
    if (action.kind === "status") return { active: true, job: { state: "unknown" } };
    return { cancelRequested: true };
  });
  render(
    <NovelModelHistory characterId="role" request={request} onSaved={vi.fn()} disabled={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByText(/The bridge · local/));
  expect(screen.queryByRole("button", { name: "Cancel active request" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check request status" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cancel active request" }));
  await screen.findByText(/Cancellation requested/);
  expect(kinds).toEqual(["history", "status", "cancel"]);
});

it("preserves an older task's author review after refreshing and reloading the page", async () => {
  const olderPlan = { ...plan, evidence: { ...evidence, chapterTitle: "Earlier chapter" } };
  const request = vi.fn<CharacterRequest>(async (req) => {
    const action = req.action as { kind: string; before?: number };
    if (action.kind !== "history") throw Error("unexpected action");
    return action.before === 10
      ? { entries: [{ id: "older", plan: olderPlan, state: "ready", result: { text: "Old suggestion" }, archivedDraftId: null }], next: null }
      : { entries: [{ id: "newer", plan, state: "ready", result: { text: "New suggestion" }, archivedDraftId: null }], next: 10 };
  });
  render(<NovelModelHistory characterId="role" request={request} onSaved={vi.fn()} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByRole("button", { name: "Load older model tasks" }));
  fireEvent.click(await screen.findByText(/Earlier chapter · local/));
  fireEvent.change(screen.getAllByRole("textbox")[1], { target: { value: "Author's older review" } });
  fireEvent.click(screen.getByRole("button", { name: "Refresh model tasks" }));
  await waitFor(() => expect(screen.queryByText(/Earlier chapter · local/)).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Load older model tasks" }));
  fireEvent.click(await screen.findByText(/Earlier chapter · local/));
  expect((screen.getAllByRole("textbox")[1] as HTMLTextAreaElement).value).toBe("Author's older review");
  expect(request.mock.calls.every(([action]) => (action.action as { kind: string }).kind === "history")).toBe(true);
});

it("keeps a saved draft visible when an older task page arrives after the post-save refresh", async () => {
  let finishAdoption = () => {};
  let finishOlderPage = () => {};
  const adoption = new Promise<void>((resolve) => {
    finishAdoption = resolve;
  });
  const olderPage = new Promise<void>((resolve) => {
    finishOlderPage = resolve;
  });
  const job = { id: "current", plan, state: "ready", result: { text: "Coat" }, archivedDraftId: null };
  const older = {
    ...job,
    id: "older",
    plan: { ...plan, evidence: { ...evidence, chapterTitle: "Earlier chapter" } },
  };
  let saved = false;
  const request = vi.fn<CharacterRequest>(async (req) => {
    const action = req.action as { kind: string; before?: number };
    if (action.kind === "adopt") {
      await adoption;
      saved = true;
      return { id: "draft" };
    }
    if (action.kind !== "history") throw new Error("unexpected action");
    if (action.before === 10) {
      await olderPage;
      return { entries: [older], next: null };
    }
    return { entries: [saved ? { ...job, archivedDraftId: "draft" } : job], next: 10 };
  });
  render(
    <NovelModelHistory characterId="role" request={request} onSaved={vi.fn()} disabled={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByText(/The bridge · local/));
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  fireEvent.click(screen.getByRole("button", { name: "Load older model tasks" }));
  await act(async () => {
    finishAdoption();
  });
  expect(screen.getByText(/The bridge · local · Saved as draft/)).toBeTruthy();

  await act(async () => {
    finishOlderPage();
  });
  expect(screen.getByText(/The bridge · local · Saved as draft/)).toBeTruthy();
  expect(screen.queryByText(/Earlier chapter · local/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Save reviewed text as a draft" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Load older model tasks" }));
  expect(await screen.findByText(/Earlier chapter · local/)).toBeTruthy();
  expect(screen.getByText(/The bridge · local · Saved as draft/)).toBeTruthy();
});

it("does not carry a review into another caller or changed model suggestion", async () => {
  let suggestion = "Original suggestion";
  const load = async () => ({ entries: [{ id: "job", plan, state: "ready", result: { text: suggestion }, archivedDraftId: null }], next: null });
  const first = vi.fn<CharacterRequest>(load);
  const second = vi.fn<CharacterRequest>(load);
  const props = { characterId: "role", onSaved: vi.fn(), disabled: false };
  const view = render(<NovelModelHistory {...props} request={first} />);
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByText(/The bridge · local/));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Private author edit" } });
  view.rerender(<NovelModelHistory {...props} request={second} />);
  await waitFor(() => expect(second).toHaveBeenCalled());
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Original suggestion");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Second edit" } });
  suggestion = "Different suggestion";
  fireEvent.click(screen.getByRole("button", { name: "Refresh model tasks" }));
  await waitFor(() => expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Different suggestion"));
});

it("explains an already saved suggestion after a lost receipt without losing later edits", async () => {
  let savedText: string | undefined;
  const onSaved = vi.fn();
  const request = vi.fn<CharacterRequest>(async req => {
    const action = req.action as { kind: string; selection?: { text: string } };
    if (action.kind === "history") return { entries: [{ id: "job", plan, state: "ready", result: { text: "Original" }, archivedDraftId: null }], next: null };
    if (action.kind === "adopt") {
      const text = action.selection?.text;
      if (savedText === undefined) { savedText = text; throw Error("receipt lost"); }
      if (savedText !== text) throw Error("visual_assets_model_already_adopted");
      return { id: "saved-draft", alreadySaved: true };
    }
    throw Error("unexpected action");
  });
  render(<NovelModelHistory characterId="role" request={request} onSaved={onSaved} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Saved model tasks" }));
  fireEvent.click(await screen.findByText(/The bridge · local/));
  const editor = screen.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: "First review" } });
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  await screen.findByRole("alert");
  fireEvent.change(editor, { target: { value: "Later unsaved edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  await screen.findByText(/already saved as a draft/);
  expect(editor.value).toBe("Later unsaved edit");
  expect(onSaved).not.toHaveBeenCalled();
  fireEvent.change(editor, { target: { value: "First review" } });
  fireEvent.click(screen.getByRole("button", { name: "Save reviewed text as a draft" }));
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
});
