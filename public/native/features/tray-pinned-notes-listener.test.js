import { describe, expect, it, vi } from "vitest";
import { setupTrayPinnedNotesListener } from "./tray-pinned-notes-listener.js";

const workspace = { workspaceId: "workspace", sceneId: "programming", runtimeMode: "tools" };
const note = { workspaceId: "workspace", sceneId: "programming", notebookId: "book", id: "pin" };

function fixture() {
  let listener;
  const unlisten = vi.fn();
  return {
    fire: (payload) => listener?.({ payload }),
    options: {
      window: { listen: vi.fn(async (_event, callback) => {
        listener = callback;
        return unlisten;
      }) },
      readEntryMode: vi.fn(async () => "regular"),
      getTarget: vi.fn(() => workspace),
      activateNotes: vi.fn(async () => true),
      openPinnedNote: vi.fn(),
      onError: vi.fn(),
    },
    unlisten,
  };
}

describe("Windows tray Notes from a regular desktop workspace", () => {
  it("registers and opens a pin with no Pi runtime configured", async () => {
    const { fire, options, unlisten } = fixture();
    const disarm = await setupTrayPinnedNotesListener(options);
    expect(disarm).toBeTypeOf("function");
    expect(options.window.listen).toHaveBeenCalledWith("studio-open-pinned-note", expect.any(Function));
    fire(note);
    await vi.waitFor(() => expect(options.openPinnedNote).toHaveBeenCalledWith(note));
    disarm();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("does not register an Explorer tools entry or an unverified desktop route", async () => {
    const { options } = fixture();
    options.readEntryMode.mockResolvedValueOnce("tools").mockRejectedValueOnce(new Error("no native context"));
    await expect(setupTrayPinnedNotesListener(options)).resolves.toBeNull();
    await expect(setupTrayPinnedNotesListener(options)).resolves.toBeNull();
    expect(options.window.listen).not.toHaveBeenCalled();
  });

  it("ignores a mismatched identity before or during navigation", async () => {
    const { fire, options } = fixture();
    await setupTrayPinnedNotesListener(options);
    fire({ ...note, sceneId: "different" });
    fire({ ...note, notebookId: null });
    expect(options.activateNotes).not.toHaveBeenCalled();
    fire(note);
    options.getTarget.mockReturnValue({ ...workspace, workspaceId: "other-workspace" });
    await Promise.resolve();
    expect(options.activateNotes).toHaveBeenCalledOnce();
    expect(options.openPinnedNote).not.toHaveBeenCalled();
  });

  it("does not open a pending pin after the source window disarms", async () => {
    const { fire, options } = fixture();
    const disarm = await setupTrayPinnedNotesListener(options);
    fire(note);
    disarm();
    await Promise.resolve();
    expect(options.openPinnedNote).not.toHaveBeenCalled();
  });
});
