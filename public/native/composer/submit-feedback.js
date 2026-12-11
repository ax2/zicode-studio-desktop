export function composerSessionKey(target) {
  return JSON.stringify([target?.sceneId, target?.workspaceId, target?.sessionId]);
}

export function createComposerSubmitFeedback(element, send, getTarget) {
  let generation = 0;
  let sessionRevision = 0;

  function clear() {
    generation += 1;
    if (element) element.hidden = true;
  }

  return {
    targetChanged(next) {
      if (composerSessionKey(next) === composerSessionKey(getTarget())) return;
      sessionRevision += 1;
      clear();
    },
    async submit(options) {
      clear();
      const ownGeneration = generation;
      const revision = sessionRevision;
      const session = composerSessionKey(getTarget());
      const isCurrent = () => revision === sessionRevision && composerSessionKey(getTarget()) === session;
      try {
        return await send(options, isCurrent);
      } catch (error) {
        if (!isCurrent() || ownGeneration !== generation) return;
        if (element) element.hidden = false;
        throw error;
      }
    },
  };
}

export async function dispatchComposerRequest({ target, command, isCurrent, request, refresh, adopt }) {
  if (!isCurrent()) return false;
  try {
    await request(command, target);
  } catch (error) {
    if (!isCurrent()) return false;
    if (error?.code !== "unknown_instance" && !String(error?.message ?? "").includes("UnknownInstance")) throw error;
    const rebound = await refresh(target);
    if (!isCurrent()) return false;
    if (composerSessionKey(rebound) !== composerSessionKey(target)) throw error;
    await adopt(rebound);
    if (!isCurrent()) return false;
    await request(command, rebound);
  }
  return isCurrent();
}
