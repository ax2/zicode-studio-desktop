// Tool routes have no Pi process. The bootstrap response can omit runtimeMode
// until the first snapshot, and older hosts omit it altogether.
export function isToolSession(target) {
  return target?.runtimeMode === "tools" || target?.sessionId?.startsWith("tools-") === true;
}

export function runtimeTarget(target) {
  const runtimeMode = isToolSession(target) ? "tools" : "ai";
  return target.runtimeMode === runtimeMode ? target : { ...target, runtimeMode };
}

// Opening Settings or another app must never create a conversation. Only a
// user transition to Chat (or an explicit draft handoff) needs a live session.
export function createChatSessionGate({ getTarget, getNavigation, permitted, spawn, switchTo }) {
  let pending;
  return function ensureChat(stillCurrent = () => true) {
    const source = getTarget();
    if (!isToolSession(source)) return Promise.resolve(stillCurrent());
    const navigation = getNavigation();
    const current = () => source === getTarget() && navigation === getNavigation() && stillCurrent();
    if (pending?.source === source && pending.navigation === navigation) return pending.result;
    const start = async () => {
      if (!(await permitted()) || !current()) return false;
      const scene = source.sceneId || "programming";
      const next = await spawn(source.workspaceId, scene);
      if (!current()) return false;
      if (!next?.instanceId || !next.sessionId || isToolSession(next) ||
        next.workspaceId !== source.workspaceId || (next.sceneId || "programming") !== scene) return false;
      await switchTo(next);
      const adopted = getTarget();
      // Pi can promote a temporary session id while the snapshot is loading.
      return !isToolSession(adopted) && adopted.instanceId === next.instanceId &&
        adopted.workspaceId === source.workspaceId && (adopted.sceneId || "programming") === scene;
    };
    const result = start().finally(() => {
      if (pending?.result === result) pending = undefined;
    });
    pending = { source, navigation, result };
    return result;
  };
}
