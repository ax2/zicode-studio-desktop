import { describe, expect, it, vi } from "vitest";
import {
  createRuntimeInstanceRefresh,
  requestBootstrapTarget,
  resolveBootstrapTarget,
} from "./bootstrap-target.js";

const temporaryRoute = {
  name: "session",
  workspaceId: "workspace-a",
  sessionId: "temporary-stale",
};

describe("resolveBootstrapTarget", () => {
  it("replaces a missing temporary runtime with a new runtime in the same workspace", async () => {
    const requestTarget = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    const spawned = {
      workspaceId: "workspace-a",
      sessionId: "temporary-new",
      instanceId: "instance-new",
    };
    const spawnTemporarySession = vi.fn().mockResolvedValue(spawned);

    await expect(
      resolveBootstrapTarget({ route: temporaryRoute, requestTarget, spawnTemporarySession }),
    ).resolves.toEqual(spawned);
    expect(spawnTemporarySession).toHaveBeenCalledWith("workspace-a");
  });

  it("does not replace a missing persisted session", async () => {
    const requestTarget = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    const spawnTemporarySession = vi.fn();

    await expect(
      resolveBootstrapTarget({
        route: { ...temporaryRoute, sessionId: "saved-session" },
        requestTarget,
        spawnTemporarySession,
      }),
    ).rejects.toThrow("Not found");
    expect(spawnTemporarySession).not.toHaveBeenCalled();
  });

  it("does not hide bootstrap failures other than a missing temporary runtime", async () => {
    const requestTarget = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("Host unavailable"), { status: 500 }));
    const spawnTemporarySession = vi.fn();

    await expect(
      resolveBootstrapTarget({ route: temporaryRoute, requestTarget, spawnTemporarySession }),
    ).rejects.toThrow("Host unavailable");
    expect(spawnTemporarySession).not.toHaveBeenCalled();
  });
});

const savedRoute = { ...temporaryRoute, sessionId: "saved-session" };

describe("requestBootstrapTarget", () => {
  it("resolves a stale saved route from the latest session in its own workspace", async () => {
    const saved = { ...savedRoute, sessionId: "latest", instanceId: "live" };
    const fetchHost = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sessions: [{ id: "latest" }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => saved });

    await expect(requestBootstrapTarget(savedRoute, fetchHost)).resolves.toEqual(saved);
    expect(fetchHost.mock.calls.flat()).toEqual([
      "/v2/bootstrap?workspaceId=workspace-a&sessionId=saved-session",
      "/v2/sessions?workspaceId=workspace-a",
      "/v2/bootstrap?workspaceId=workspace-a&sessionId=latest",
    ]);
  });

  it("stops if the suggested saved session has also been removed", async () => {
    const fetchHost = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sessions: [{ id: "also-stale" }] }) })
      .mockResolvedValue({ ok: false, status: 404 });

    await expect(requestBootstrapTarget(savedRoute, fetchHost)).rejects.toMatchObject({
      status: 404,
    });
    expect(fetchHost).toHaveBeenCalledTimes(3);
  });

  it("takes temporary 404s directly to same-workspace recovery", async () => {
    const fetchHost = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    const spawned = { ...temporaryRoute, sessionId: "temporary-fresh", instanceId: "live" };
    const spawnTemporarySession = vi.fn().mockResolvedValue(spawned);
    await expect(
      resolveBootstrapTarget({
        route: temporaryRoute,
        requestTarget: (route) => requestBootstrapTarget(route, fetchHost),
        spawnTemporarySession,
      }),
    ).resolves.toEqual(spawned);
    expect(fetchHost).toHaveBeenCalledExactlyOnceWith(
      "/v2/bootstrap?workspaceId=workspace-a&sessionId=temporary-stale",
    );
    expect(spawnTemporarySession).toHaveBeenCalledExactlyOnceWith("workspace-a");
  });

  it.each([
    [{ ...savedRoute, sessionId: "tools-local" }, {}],
    [savedRoute, { recoverMissing: false }],
  ])("skips recent sessions for tools and exact lookups", async (route, options) => {
    const fetchHost = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    await expect(requestBootstrapTarget(route, fetchHost, options)).rejects.toMatchObject({
      status: 404,
    });
    expect(fetchHost).toHaveBeenCalledTimes(1);
  });
});

describe("connection instance refresh", () => {
  function setup() {
    let target = { ...savedRoute, instanceId: "old" };
    const requestTarget = vi.fn();
    const applyTarget = vi.fn((next) => {
      target = next;
    });
    const refresh = createRuntimeInstanceRefresh({
      getTarget: () => target,
      requestTarget,
      applyTarget,
    });
    return { refresh, requestTarget, applyTarget };
  }

  it("repins the instance while preserving the active session binding", async () => {
    const { refresh, requestTarget, applyTarget } = setup();
    requestTarget.mockResolvedValue({ ...savedRoute, instanceId: "new" });

    await refresh(true);

    expect(applyTarget).toHaveBeenCalledExactlyOnceWith({ ...savedRoute, instanceId: "new" });
  });

  it("ignores a late result after leaving and returning to the same session", async () => {
    const { refresh, requestTarget, applyTarget } = setup();
    const { promise, resolve } = Promise.withResolvers();
    requestTarget.mockReturnValue(promise);
    const lookup = refresh(true);
    applyTarget({ ...savedRoute, sessionId: "another", instanceId: "other" });
    applyTarget({ ...savedRoute, instanceId: "old" });
    applyTarget.mockClear();

    resolve({ ...savedRoute, instanceId: "late" });
    await lookup;

    expect(applyTarget).not.toHaveBeenCalled();
  });

  it("invalidates a response when the connection is lost again", async () => {
    const { refresh, requestTarget, applyTarget } = setup();
    const { promise, resolve } = Promise.withResolvers();
    requestTarget.mockReturnValue(promise);
    const lookup = refresh(true);
    await refresh(false);
    resolve({ ...savedRoute, instanceId: "late" });

    await lookup;

    expect(applyTarget).not.toHaveBeenCalled();
  });

  it.each([
    { workspaceId: "wrong-workspace" },
    { sessionId: "wrong-session" },
  ])("rejects an instance for a different route (%j)", async (change) => {
    const { refresh, requestTarget, applyTarget } = setup();
    requestTarget.mockResolvedValue({ ...savedRoute, instanceId: "wrong", ...change });

    await refresh(true);

    expect(applyTarget).not.toHaveBeenCalled();
  });
});
