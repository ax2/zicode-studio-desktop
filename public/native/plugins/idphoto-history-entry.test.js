import { expect, it, vi } from "vitest";
import { createBuiltinHistoryGateway } from "../../../frontend/src/features/idphoto/IdPhotoHistory";
import { createAuthenticatedHostFetch } from "../features/remote-auth.js";
import { IDPHOTO_HISTORY_PACKAGE_ID, mountIdPhotoHistoryPackage } from "./idphoto-history-entry.js";

const originalId = "com.zicode.idphoto";

function fixture() {
  const container = document.createElement("div");
  document.body.append(container);
  const target = { sceneId: "programming", workspaceId: "first", sessionId: "session" };
  const listeners = new Set();
  const original = { enabled: true, permissions: { "storage.plugin": true } };
  const approved = {
    id: IDPHOTO_HISTORY_PACKAGE_ID, enabled: true, origin: "developer", version: "0.1.0",
    permissions: { "storage.plugin": true },
    activationReview: { packageRevision: "approved" },
    views: [{ id: "idphoto.history", location: "main", entry: "views/main.html" }],
  };
  let installed = approved;
  const registry = {
    get: id => id === originalId ? original : installed,
    subscribe: listen => { listeners.add(listen); return () => listeners.delete(listen); },
  };
  const viewHost = { deactivate: vi.fn(), renderContent: vi.fn() };
  const onMounted = vi.fn();
  const mount = () => mountIdPhotoHistoryPackage({ registry, viewHost, getTarget: () => target, container, onMounted });
  const update = () => { for (const listener of listeners) listener(); };
  return {
    container, target, original, approved, viewHost, onMounted, mount, update,
    uninstall() { installed = null; update(); },
  };
}

it("returns to built-in history after package revoke, uninstall or View rejection", () => {
  const f = fixture();
  const dispose = f.mount();
  try {
    expect(f.onMounted).toHaveBeenLastCalledWith("package");
    const [container, pkg, view, guard] = f.viewHost.renderContent.mock.calls[0];
    expect([container, pkg.id, view]).toEqual([f.container, IDPHOTO_HISTORY_PACKAGE_ID, "idphoto.history"]);
    expect(guard.verify()).toBe(true);
    guard.onFailure();
    expect(f.onMounted).toHaveBeenLastCalledWith("builtin");
    expect(guard.verify()).toBe(false);
    expect(f.viewHost.deactivate).toHaveBeenCalledWith(IDPHOTO_HISTORY_PACKAGE_ID);
    f.update();
    expect(f.viewHost.renderContent).toHaveBeenCalledTimes(1);
    f.approved.activationReview.packageRevision = "replacement";
    f.update();
    expect(f.onMounted).toHaveBeenLastCalledWith("package");
    f.approved.permissions["storage.plugin"] = false;
    f.update();
    expect(f.onMounted).toHaveBeenLastCalledWith("builtin");
    f.approved.permissions["storage.plugin"] = true;
    f.update();
    expect(f.onMounted).toHaveBeenLastCalledWith("package");
    f.uninstall();
    expect(f.onMounted).toHaveBeenLastCalledWith("builtin");
  } finally {
    dispose();
    f.container.remove();
  }
});

it("hides history during original revocation or scope changes and unmounts on leaving", () => {
  const f = fixture();
  const dispose = f.mount();
  try {
    const old = f.viewHost.renderContent.mock.calls[0][3];
    f.original.permissions["storage.plugin"] = false;
    f.update();
    expect(old.verify()).toBe(false);
    expect(f.onMounted).toHaveBeenLastCalledWith("denied");
    f.original.permissions["storage.plugin"] = true;
    f.update();
    expect(f.onMounted).toHaveBeenLastCalledWith("package");
    const next = f.viewHost.renderContent.mock.calls.at(-1)[3];
    f.target.workspaceId = "second";
    expect(next.verify()).toBe(false);
  } finally {
    dispose();
    f.container.remove();
  }
  expect(f.viewHost.deactivate).toHaveBeenLastCalledWith(IDPHOTO_HISTORY_PACKAGE_ID);
});

it("uses the authenticated desktop transport for built-in list and PNG preview", async () => {
  const sheet = "idphoto-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
  const fetchImpl = vi.fn(async (url, init) => {
    expect(init.headers.get("x-zicode-desktop-token")).toBe("fixture-desktop-token");
    const query = new URL(url).searchParams;
    return query.has("fileName")
      ? Response.json({ fileName: sheet, png: "AAAA" })
      : Response.json({ items: [{ fileName: sheet, modifiedAt: null }], hasMore: false });
  });
  const hostFetch = createAuthenticatedHostFetch({ location: window.location, desktopToken: "fixture-desktop-token", fetchImpl });
  const gateway = createBuiltinHistoryGateway({ workspaceId: "first", sceneId: "programming" }, hostFetch);
  expect((await gateway.list(0)).items[0].fileName).toBe(sheet);
  expect(await gateway.preview(sheet)).toEqual({ fileName: sheet, png: "AAAA" });
});
