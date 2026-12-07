import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { NotesSyncConflictsReview } from "./NotesSyncConflictsReview";

const fixture = JSON.parse(readFileSync("tests/fixtures/notes-sync-conflicts/contract.json", "utf8"));
const { workspaceId, sceneId, revision, runId } = fixture.requests.list;
afterEach(cleanup);
function setup(stale = false) {
  setLocale("en");
  const onApplied = vi.fn();
  const invoke = vi.fn(async (_: string, args: {request: Record<string, unknown>}) => {
    const value = fixture.responses[String(args.request.kind)];
    return stale ? {...value, revision: "other"} : value;
  });
  const view = render(<NotesSyncConflictsReview scope={{workspaceId,sceneId,revision,runId}} enabled current={() => true}
    invoke={invoke} libraryId="synthetic-library" onApplied={onApplied} onClose={() => {}}/>);
  return {view,invoke,onApplied};
}
it("compares both full versions and requires explicit local confirmation without starting a sync", async () => {
  const {view,invoke,onApplied} = setup();
  fireEvent.click(await view.findByRole("button", {name:"Compare versions"}));
  await view.findByText("Local synthetic body"); await view.findByText("Cloud synthetic body");
  fireEvent.change(view.getByRole("combobox"), {target:{value:"both"}});
  fireEvent.click(view.getByRole("button", {name:"Review choices"}));
  expect(invoke.mock.calls).toHaveLength(2);
  fireEvent.click(view.getByRole("button", {name:"Confirm and save locally"}));
  await waitFor(() => expect(onApplied).toHaveBeenCalledWith(fixture.responses.apply));
  expect(invoke.mock.calls).toEqual(["list","detail","apply"].map(kind => ["notes_sync_conflicts", {request:fixture.requests[kind]}]));
});
it("rejects a review captured for another configuration", async () => {
  const {view,invoke,onApplied} = setup(true);
  await view.findByRole("alert");
  expect(view.queryByRole("combobox")).toBeNull();
  expect(onApplied).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("keeps the review open until an explicitly confirmed local save reports its result", async () => {
  setLocale("en");
  let finish!: (value: unknown) => void;
  const onApplied = vi.fn(), onClose = vi.fn();
  const invoke = vi.fn(async (_: string, args: {request: Record<string, unknown>}) => {
    if (args.request.kind === "apply") return new Promise(resolve => { finish = resolve; });
    return fixture.responses[String(args.request.kind)];
  });
  const view = render(<NotesSyncConflictsReview scope={{workspaceId,sceneId,revision,runId}} enabled current={() => true}
    invoke={invoke} libraryId="synthetic-library" onApplied={onApplied} onClose={onClose} />);
  fireEvent.change(await view.findByRole("combobox"), { target: { value: "both" } });
  fireEvent.click(view.getByRole("button", { name: "Review choices" }));
  fireEvent.click(view.getByRole("button", { name: "Confirm and save locally" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  const close = view.getByRole("button", { name: "Close conflict review" }) as HTMLButtonElement;
  expect(close.disabled).toBe(true);
  fireEvent.click(close);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => finish(fixture.responses.apply));
  await waitFor(() => expect(onApplied).toHaveBeenCalledOnce());
  expect(close.disabled).toBe(false);
});

it("lets the user close while a read is pending, without applying choices", async () => {
  setLocale("en");
  let finish!: (value: unknown) => void;
  const onClose = vi.fn();
  const invoke = vi.fn(async () => new Promise(resolve => { finish = resolve; }));
  const view = render(<NotesSyncConflictsReview scope={{workspaceId,sceneId,revision,runId}} enabled current={() => true}
    invoke={invoke} libraryId="synthetic-library" onApplied={vi.fn()} onClose={onClose} />);
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  fireEvent.click(view.getByRole("button", { name: "Close conflict review" }));
  expect(onClose).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => finish(fixture.responses.list));
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("allows close after an uncertain save failure without reporting success", async () => {
  setLocale("en");
  let fail!: (reason: Error) => void;
  const onApplied = vi.fn(), onClose = vi.fn();
  const invoke = vi.fn(async (_: string, args: {request: Record<string, unknown>}) => {
    if (args.request.kind === "apply") return new Promise((_resolve, reject) => { fail = reject; });
    return fixture.responses[String(args.request.kind)];
  });
  const view = render(<NotesSyncConflictsReview scope={{workspaceId,sceneId,revision,runId}} enabled current={() => true}
    invoke={invoke} libraryId="synthetic-library" onApplied={onApplied} onClose={onClose} />);
  fireEvent.change(await view.findByRole("combobox"), { target: { value: "both" } });
  fireEvent.click(view.getByRole("button", { name: "Review choices" }));
  fireEvent.click(view.getByRole("button", { name: "Confirm and save locally" }));
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  await act(async () => fail(new Error("response lost")));
  await view.findByRole("alert");
  fireEvent.click(view.getByRole("button", { name: "Close conflict review" }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onApplied).not.toHaveBeenCalled();
  expect(invoke.mock.calls.filter(([, args]) => args.request.kind === "apply")).toHaveLength(1);
});
