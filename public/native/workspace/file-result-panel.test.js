import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupFileResultPanel } from "./file-result-panel.js";

describe("file result panel", () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="file-sidebar-toggle"></button>
      <aside id="file-sidebar" class="collapsed">
        <button data-result-view="files"></button>
        <button data-result-view="artifacts"></button>
        <button data-result-view="changes"></button>
        <button id="file-sidebar-up" data-files-only></button>
        <button id="file-sidebar-finder" data-files-only></button>
        <div id="file-sidebar-path"></div>
        <div id="file-list"></div>
        <div id="file-sidebar-artifacts" hidden></div>
        <div id="file-sidebar-changes" hidden></div>
      </aside>`;
  });

  it("loads lazily, reveals a file, and delegates opening the current directory", async () => {
    const listFiles = vi.fn().mockImplementation(async (_workspaceId, path) => ({
      entries: path
        ? [{ name: "note.txt", relativePath: "fixture/note.txt", kind: "file" }]
        : [{ name: "fixture", relativePath: "fixture", kind: "directory" }],
    }));
    const openWorkspaceEntry = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const panel = setupFileResultPanel({
      data: { listFiles },
      workspaceId: "workspace-a",
      openWorkspaceEntry,
      listArtifacts: vi.fn(),
      onError,
    });

    expect(listFiles).not.toHaveBeenCalled();
    document.getElementById("file-sidebar-toggle").click();
    await vi.waitFor(() => expect(document.querySelector(".file-item.directory")).toBeTruthy());
    expect(listFiles).toHaveBeenCalledWith("workspace-a", "");

    panel.locateFile("fixture/note.txt");
    await vi.waitFor(() =>
      expect(document.querySelector(".file-item.is-highlighted")?.dataset.path).toBe(
        "fixture/note.txt",
      ),
    );
    expect(document.getElementById("file-sidebar-up").disabled).toBe(false);
    document.getElementById("file-sidebar-finder").click();
    expect(openWorkspaceEntry).toHaveBeenCalledWith("fixture");
    document.getElementById("file-sidebar-up").click();
    await vi.waitFor(() => expect(document.getElementById("file-sidebar-up").disabled).toBe(true));
    expect(onError).not.toHaveBeenCalled();
  });

  it("selects artifacts and preserves change diffs when locating a changed file", async () => {
    const listArtifacts = vi.fn().mockResolvedValue({
      snapshot: { artifacts: [{ id: "artifact-a", title: "Saved result" }] },
    });
    const panel = setupFileResultPanel({
      data: {
        listFiles: vi.fn().mockResolvedValue({
          entries: [{ name: "note.txt", relativePath: "fixture/note.txt", kind: "file" }],
        }),
      },
      workspaceId: "workspace-a",
      openWorkspaceEntry: vi.fn(),
      listArtifacts,
      onError: vi.fn(),
    });

    expect(listArtifacts).not.toHaveBeenCalled();
    document.querySelector('[data-result-view="artifacts"]').click();
    await vi.waitFor(() =>
      expect(document.querySelector("#file-sidebar-artifacts button")?.textContent).toContain(
        "Saved result",
      ),
    );
    const opened = vi.fn();
    window.addEventListener("zicode:open-artifact", opened, { once: true });
    document.querySelector("#file-sidebar-artifacts button").click();
    expect(opened.mock.calls[0][0].detail).toEqual({ artifactId: "artifact-a" });

    panel.recordTool({
      toolName: "edit",
      args: { path: "fixture/note.txt", oldText: "before", newText: "after" },
    });
    panel.openChanges();
    const row = document.querySelector(".file-sidebar-change-row");
    row.click();
    expect(row.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".file-sidebar-change-diff").textContent).toMatch(
      /before.*after/s,
    );
    const [, locate] = document.querySelectorAll(".file-sidebar-change-locate");
    locate.click();
    expect(document.querySelector('[data-result-view="files"]').getAttribute("aria-selected")).toBe(
      "true",
    );
    await vi.waitFor(() =>
      expect(document.querySelector(".file-item.is-highlighted")?.dataset.path).toBe(
        "fixture/note.txt",
      ),
    );
  });
});
