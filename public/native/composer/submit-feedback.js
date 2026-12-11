function sessionKey(target) {
  return JSON.stringify([target?.sceneId, target?.workspaceId, target?.sessionId]);
}

export function createComposerSubmitFeedback(element, send, getTarget) {
  let generation = 0;

  function clear() {
    generation += 1;
    if (element) element.hidden = true;
  }

  return {
    targetChanged(next) {
      if (sessionKey(next) !== sessionKey(getTarget())) clear();
    },
    async submit(options) {
      clear();
      const ownGeneration = generation;
      const session = sessionKey(getTarget());
      try {
        return await send(options);
      } catch (error) {
        if (element && ownGeneration === generation && sessionKey(getTarget()) === session) {
          element.hidden = false;
        }
        throw error;
      }
    },
  };
}
