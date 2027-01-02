import { expect, it, vi } from "vitest";
import { t } from "../../i18n.js";
import { createToolApplicationOpener } from "./tool-application-open.js";

const id = "com.zicode.idphoto";
const capability = "idphoto.layout";
const entry = { id: `${id}:open` };

function fixture() {
  const plugin = {
    id,
    version: "1.0.0",
    origin: "builtIn",
    enabled: true,
    capabilities: [{ id: capability }],
  };
  const target = { sceneId: "writing", workspaceId: "demo", sessionId: "session" };
  const state = { active: true, revision: 1 };
  const focusTool = vi.fn(() => true);
  const openTool = vi.fn();
  const mutate = vi.fn(async () => {});
  const activate = vi.fn(async () => true);
  const notify = vi.fn();
  const open = createToolApplicationOpener({
    getTarget: () => target,
    getRevision: () => state.revision,
    registry: new Map([[id, plugin]]),
    activate,
    isActive: (candidate) => candidate === id && state.active,
    applicationViews: new Map([[id, { focusTool }]]),
    pluginViewHost: { openTool },
    toolAccessStore: { mutate },
    notify,
  });
  return {
    plugin,
    target,
    state,
    focusTool,
    openTool,
    mutate,
    activate,
    notify,
    run: (item = entry) => open(id, capability, "1.0.0", item),
  };
}

it("records one application opening when its built-in layout receives focus", async () => {
  const f = fixture();
  await f.run();
  expect(f.activate).toHaveBeenCalledWith(id, { showNavigation: false });
  expect(f.focusTool).toHaveBeenCalledWith(capability);
  expect(f.mutate).toHaveBeenCalledTimes(1);
  expect(f.mutate).toHaveBeenCalledWith(
    { sceneId: "writing", workspaceId: "demo" },
    { kind: "recentRecord", id: entry.id },
  );
  expect(f.openTool).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
});

it.each([
  "developer",
  "signed",
])("keeps %s plugins on the external View handshake", async (origin) => {
  const f = fixture();
  f.plugin.origin = origin;
  await f.run();
  expect(f.focusTool).not.toHaveBeenCalled();
  expect(f.mutate).not.toHaveBeenCalled();
  const confirm = f.openTool.mock.calls[0][2];
  confirm();
  confirm();
  expect(f.mutate).toHaveBeenCalledTimes(1);
});

it("does not navigate for mismatched or disabled entries", async () => {
  const f = fixture();
  await f.run({ id: "manual.tool:other" });
  await f.run({ ...entry, disabled: true });
  f.plugin.enabled = false;
  await f.run();
  expect(f.activate).not.toHaveBeenCalled();
  expect(f.mutate).not.toHaveBeenCalled();
});

it("leaves focus and recents untouched when the user declines navigation", async () => {
  const f = fixture();
  f.activate.mockResolvedValue(false);
  await f.run();
  expect(f.focusTool).not.toHaveBeenCalled();
  expect(f.mutate).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
});

it("does not expose a history write error or repeat the opening after a failure", async () => {
  const f = fixture();
  f.mutate.mockRejectedValueOnce(new Error("private workspace details"));
  await f.run();
  expect(f.notify).toHaveBeenCalledWith(t("Tool history could not be loaded or saved."));
  expect(f.mutate).toHaveBeenCalledTimes(1);
  expect(f.focusTool).toHaveBeenCalledTimes(1);
  expect(f.openTool).not.toHaveBeenCalled();
});

it("requires a current capability and an affirmative result from the mounted app", async () => {
  const f = fixture();
  f.plugin.capabilities = [];
  await f.run();
  expect(f.focusTool).not.toHaveBeenCalled();
  f.plugin.capabilities = [{ id: capability }];
  f.focusTool.mockReturnValueOnce(false).mockImplementationOnce(() => {
    throw new Error("private app details");
  });
  await f.run();
  await f.run();
  expect(f.notify).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(f.notify.mock.calls)).not.toContain("private app details");
  expect(f.mutate).not.toHaveBeenCalled();
  expect(f.openTool).not.toHaveBeenCalled();
  await f.run();
  expect(f.mutate).toHaveBeenCalledTimes(1);
});

it.each([
  [
    "workspace",
    (f) => {
      f.target.workspaceId = "other";
    },
  ],
  [
    "session",
    (f) => {
      f.target.sessionId = "other";
    },
  ],
  [
    "catalog",
    (f) => {
      f.state.revision++;
    },
  ],
  [
    "version",
    (f) => {
      f.plugin.version = "2.0.0";
    },
  ],
  [
    "enabled",
    (f) => {
      f.plugin.enabled = false;
    },
  ],
  [
    "active application",
    (f) => {
      f.state.active = false;
    },
  ],
])("drops stale navigation and confirmation when the %s changes", async (_, change) => {
  const opening = fixture();
  opening.activate.mockImplementation(async () => {
    change(opening);
    return true;
  });
  await opening.run();
  expect(opening.focusTool).not.toHaveBeenCalled();
  expect(opening.mutate).not.toHaveBeenCalled();

  const confirming = fixture();
  confirming.focusTool.mockImplementation(() => {
    change(confirming);
    return true;
  });
  await confirming.run();
  expect(confirming.focusTool).toHaveBeenCalledTimes(1);
  expect(confirming.mutate).not.toHaveBeenCalled();
});
