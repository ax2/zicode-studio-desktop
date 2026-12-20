import { inspectInstalledShell, inspectStartingInstalledShell } from "./verify-windows-installed-shell.mjs";

async function inspectPiRuntime() {
  let stage = "trusted workspace route";
  let adapter;
  let timer;
  try {
    const origin = location.origin;
    const trusted = () => location.protocol === "http:" && location.hostname === "127.0.0.1" &&
      Boolean(location.port) && location.origin === origin && window.top === window;
    if (!trusted()) return { error: "Expected the isolated top-level Studio origin" };

    // Discovery can precede app.js registering the workspace fetch adapter.
    // Use one startup deadline for both shell readiness and route activation.
    const deadline = performance.now() + 20_000;
    for (;;) {
      if (!trusted()) return { error: "Studio origin changed during startup" };
      const missing = typeof window.__TAURI_INTERNALS__?.invoke !== "function" ? "native bridge"
        : typeof window.__zicodeDesktopToken !== "string" || !window.__zicodeDesktopToken ? "desktop identity"
        : typeof window.__zicodeHostFetch !== "function" ? "Host adapter" : null;
      if (!missing) break;
      if (performance.now() >= deadline) return { error: "Studio startup missing " + missing };
      await new Promise((resolve) => setTimeout(resolve, 125));
    }
    stage = "workspace module loading";
    const [{ parseAppRoute }, { requestBootstrapTarget }, { HostRuntimeAdapter }, { RuntimeGateway }] =
      await Promise.all([
        import("/native/utils/router.js"),
        import("/native/transport/bootstrap-target.js"),
        import("/native/transport/runtime-adapter.js"),
        import("/native/transport/runtime-gateway.js"),
      ]);
    let route;
    do {
      route = parseAppRoute(location.pathname);
      if (route.name === "session" && !route.sessionId.startsWith("temporary-")) break;
      await new Promise((resolve) => setTimeout(resolve, 125));
    } while (performance.now() < deadline);
    if (route.name !== "session" || route.sessionId.startsWith("temporary-") ||
        route.sessionId.startsWith("tools-")) {
      return { error: "Start a fresh isolated Studio AI session before running this read-only probe" };
    }
    const originalPath = location.pathname;
    stage = "live bootstrap target";
    const target = await requestBootstrapTarget(route, (input) =>
      window.__zicodeHostFetch(input, {
        redirect: "error", signal: AbortSignal.timeout(5000),
      }), { recoverMissing: false });
    if (target.workspaceId !== route.workspaceId || target.sessionId !== route.sessionId ||
        typeof target.instanceId !== "string" || !target.instanceId ||
        target.runtimeMode !== "ai" || location.pathname !== originalPath) {
      return { error: "The isolated workspace is not bound to a live Pi runtime" };
    }

    // Use the normal process-local desktop handshake inside its own origin.
    // No authentication material crosses the debugger boundary or enters the report.
    stage = "loopback runtime connection";
    const socket = new URL("/v2/ws", location.origin);
    socket.protocol = "ws:";
    adapter = new HostRuntimeAdapter({
      url: socket.href,
      clientId: "isolated-pi-smoke-" + crypto.randomUUID(),
      clientType: "desktop",
      desktopToken: window.__zicodeDesktopToken,
      p2pEnabled: false,
    });
    const runtime = new RuntimeGateway(adapter);
    adapter.connect();
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Read-only Pi checks timed out")), 24_000);
    });
    await Promise.race([adapter.ready(), timeout]);

    async function read(command) {
      const frame = await Promise.race([runtime.request({ type: command }, target), timeout]);
      const response = frame?.response;
      if (frame?.type !== "runtime_response" || frame.acceptance !== "accepted" ||
          response?.type !== "response" || response.command !== command ||
          response.success !== true || !response.data || location.pathname !== originalPath) {
        throw new Error("Unexpected Pi response");
      }
      return response.data;
    }

    const started = performance.now();
    stage = "Pi get_state";
    const state = await read("get_state");
    if (state.sessionId !== target.sessionId || state.isStreaming !== false ||
        state.isCompacting !== false || state.messageCount !== 0) {
      return { error: "Pi state did not confirm the same empty, idle isolated session" };
    }
    stage = "Pi get_commands";
    const { commands } = await read("get_commands");
    if (!Array.isArray(commands) ||
        !commands.some((command) => command.name === "picot-config" && command.source === "extension")) {
      return { error: "The bundled picot-config extension command was missing from the Pi reply" };
    }
    return {
      runtimeMode: "ai",
      sameWorkspaceSession: true,
      getState: { success: true, empty: true, idle: true },
      getCommands: { success: true, count: commands.length, picotConfigSource: "extension" },
      elapsedMs: Math.round(performance.now() - started),
    };
  } catch {
    return { error: "Installed Pi Host probe failed during " + stage };
  } finally {
    clearTimeout(timer);
    adapter?.disconnect();
  }
}

const [debuggerOrigin, hostOrigin, ...extra] = process.argv.slice(2);
if (!debuggerOrigin || !hostOrigin || extra.length) {
  console.error("Usage: node windows-installed-pi-host.mjs <debugger origin> <host origin>");
  process.exitCode = 2;
} else {
  try {
    // Only retry read-only page discovery across the initial WebView navigation.
    // Never repeat the runtime connection or either RPC.
    await inspectStartingInstalledShell(debuggerOrigin, hostOrigin, () => true, () => {
      if (window.top !== window) return { error: "Unexpected child frame" };
      if (document.readyState !== "complete" || typeof window.__zicodeHostFetch !== "function")
        return { startupPending: "native-api" };
      return { ready: true };
    });
    const result = await inspectInstalledShell(debuggerOrigin, hostOrigin, inspectPiRuntime);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
