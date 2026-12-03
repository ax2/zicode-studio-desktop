/**
 * Resolve the runtime target for a session route.
 *
 * Temporary session ids are process-local: they are intentionally never
 * persisted. A route can therefore outlive the host process that created it
 * after an app update, crash, or a second ZiCode Studio Desktop instance starts. In that one
 * case, recover by creating a new temporary runtime for the same workspace.
 */
export async function resolveBootstrapTarget({ route, requestTarget, spawnTemporarySession }) {
  try {
    return await requestTarget(route);
  } catch (error) {
    if (!isMissingTemporarySession(route, error)) throw error;
    return spawnTemporarySession(route.workspaceId);
  }
}

function isMissingTemporarySession(route, error) {
  return route?.sessionId?.startsWith("temporary-") && error?.status === 404;
}

export async function requestBootstrapTarget(route, fetchHost, { recoverMissing = true } = {}) {
  const query = new URLSearchParams({
    workspaceId: route.workspaceId,
    sessionId: route.sessionId,
  });
  const response = await fetchHost(`/v2/bootstrap?${query}`);
  if (response.ok) return response.json();

  if (
    recoverMissing &&
    response.status === 404 &&
    !isMissingTemporarySession(route, response) &&
    !route.sessionId.startsWith("tools-")
  ) {
    // A concurrently removed saved session can disappear between listing and bootstrap.
    const listQuery = new URLSearchParams({ workspaceId: route.workspaceId });
    const list = await fetchHost(`/v2/sessions?${listQuery}`)
      .then((result) => (result.ok ? result.json() : null))
      .catch(() => null);
    const id = list?.sessions?.[0]?.id;
    if (id && id !== route.sessionId) {
      return requestBootstrapTarget({ ...route, sessionId: id }, fetchHost, {
        recoverMissing: false,
      });
    }
  }

  const error = new Error(
    response.status === 503
      ? "ZiCode Studio Desktop is offline. Open it on your computer and retry."
      : "This ZiCode Studio Desktop runtime is stopped or unavailable",
  );
  error.status = response.status;
  if (response.status === 503) error.code = "desktop_offline";
  throw error;
}

export function createRuntimeInstanceRefresh({ getTarget, requestTarget, applyTarget }) {
  let generation = 0;
  return async (connected) => {
    const currentGeneration = ++generation;
    const current = getTarget();
    if (!connected || !current?.sessionId || current.sessionId.startsWith("temporary-")) return;

    const next = await requestTarget(current).catch(() => null);
    if (
      !next?.instanceId ||
      currentGeneration !== generation ||
      getTarget() !== current ||
      next.workspaceId !== current.workspaceId ||
      next.sessionId !== current.sessionId ||
      next.instanceId === current.instanceId
    ) {
      return;
    }
    applyTarget({ ...current, instanceId: next.instanceId });
  };
}
