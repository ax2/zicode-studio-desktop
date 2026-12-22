import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export function localOrigin(value) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.href !== `${url.origin}/`
  ) {
    throw new Error("Expected a private loopback origin for Studio verification");
  }
  return url;
}

export function selectInstalledShell(targets, host, debug, matches = () => true) {
  const matching = targets.filter(({ type, url }) => {
    if (type !== "page") return false;
    try { const pageUrl = new URL(url); return pageUrl.origin === host.origin && matches(pageUrl); }
    catch { return false; }
  });
  if (matching.length > 1) throw new Error("Multiple WebViews match the installed Studio shell");
  if (!matching.length) return null;
  const socket = new URL(matching[0].webSocketDebuggerUrl);
  if (
    socket.protocol !== "ws:" ||
    socket.host !== debug.host ||
    socket.username ||
    socket.password ||
    socket.search ||
    socket.hash ||
    !/^\/devtools\/page\/[\w-]+$/.test(socket.pathname)
  ) {
    throw new Error("Studio shell debugger does not belong to the private WebView");
  }
  return socket;
}

async function inspectInstalledViews() {
  const visible = (element) =>
    Boolean(
      element?.getClientRects().length &&
        !element.closest("[hidden], .hidden, .plugin-surface-hidden"),
    );
  const activity = (id) => document.querySelector(`button[data-plugin-id="${id}"]`);
  const waitFor = async (check, label) => {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Missing installed Studio ${label}`);
  };
  const routes = [
    ["browser", "com.zicode.browser", "input.browser-address"],
    ["mail", "com.zicode.mail", ".mail-local"],
    ["blog", "com.zicode.blog", ".blog-workspace"],
    ["notes", "com.zicode.notes", ".notes-nav, .notes-state-panel"],
    ["visual-assets", "com.zicode.visual-assets", ".visual-assets-shell .visual-assets-nav"],
    ["tools", "core.tools", ".tool-center-grid, .tool-center-root, .tool-center-extras"],
  ];
  const enabled = (id) => visible(activity(id)) && !activity(id).disabled;
  try {
    await waitFor(() => enabled("com.zicode.mail"), "Mail entry");
    const visited = [];
    for (const [name, id, selector] of routes) {
      await waitFor(() => enabled(id), `${name} entry`);
      activity(id).click();
      await waitFor(
        () =>
          document.body.dataset.activePlugin === id &&
          [...document.querySelectorAll(selector)].some(visible),
        `${name} view`,
      );
      visited.push(name);
    }
    return { visibleEnabledEntry: "Mail", visited };
  } catch (error) {
    return { error: error.message };
  }
}

function startupFailure(reason, transient = false) {
  return Object.assign(new Error(`Installed Studio startup probe failed (${reason})`), { transient });
}

function observeStartupResponse(message, observed) {
  if (message.error) {
    // The remote message only classifies a narrow set of known CDP context transitions.
    const contextChanged = message.error.code === -32000 &&
      /^(Cannot find context with specified id|Execution context was destroyed\.?|Cannot find default execution context)$/
        .test(message.error.message);
    return contextChanged ? startupFailure("context-transition", true) : startupFailure("cdp-error");
  }
  if (message.result?.exceptionDetails) return startupFailure("evaluation-exception");
  if (message.result?.result?.subtype === "null" && observed === null)
    return startupFailure("origin-transition", true);
  if (observed?.startupPending === "native-api") return startupFailure("native-api-not-ready", true);
  if (observed?.error || observed?.registrationFailure) return startupFailure("probe-rejected");
  if (!observed || typeof observed !== "object") return startupFailure("missing-value");
  return null;
}

function evaluateShell(endpoint, origin, probe, args, startupTimeout) {
  const socket = new WebSocket(endpoint);
  let timeout;
  return new Promise((resolve, reject) => {
    timeout = setTimeout(() => reject(startupTimeout === undefined
      ? new Error("Installed Studio views timed out") : startupFailure("evaluation-timeout")),
    startupTimeout ?? 58_000);
    socket.addEventListener(
      "open",
      () =>
        socket.send(
          JSON.stringify({
            id: 1,
            method: "Runtime.evaluate",
            params: {
              expression: `location.origin === ${JSON.stringify(origin)} ? (${probe})(...${JSON.stringify(args)}) : null`,
              awaitPromise: true,
              returnByValue: true,
            },
          }),
        ),
      { once: true },
    );
    socket.addEventListener("message", ({ data }) => {
      try {
        const message = JSON.parse(data);
        if (message.id !== 1) return;
        const observed = message.result?.result?.value;
        if (startupTimeout !== undefined) {
          const failure = observeStartupResponse(message, observed);
          if (failure) reject(failure);
          else resolve(observed);
        } else if (!observed || message.error || message.result?.exceptionDetails || observed.error) {
          reject(new Error(observed?.error ?? "Installed Studio shell evaluation failed"));
        } else resolve(observed);
      } catch {
        reject(new Error("Invalid installed Studio debugger response"));
      }
    });
    socket.addEventListener(
      "error",
      () => reject(new Error("Installed Studio debugger connection failed")),
      { once: true },
    );
    socket.addEventListener(
      "close",
      () => reject(new Error("Installed Studio debugger closed before verification")),
      { once: true },
    );
  }).finally(() => {
    clearTimeout(timeout);
    socket.close();
  });
}

export function inspectInstalledShell(debugUrl, hostUrl, probe, ...args) {
  return inspectMatchingInstalledShell(debugUrl, hostUrl, () => true, probe, ...args);
}

export function inspectMatchingInstalledShell(debugUrl, hostUrl, matches, probe, ...args) {
  return inspectMatchingShell(debugUrl, hostUrl, matches, probe, args, false);
}

// Startup probes can be retried only when they perform no window or application mutations.
export function inspectStartingInstalledShell(debugUrl, hostUrl, matches, readOnlyProbe, ...args) {
  return inspectMatchingShell(debugUrl, hostUrl, matches, readOnlyProbe, args, true);
}

async function inspectMatchingShell(debugUrl, hostUrl, matches, probe, args, startup) {
  let debug, host;
  try {
    debug = localOrigin(debugUrl);
    host = localOrigin(hostUrl);
  } catch (error) {
    if (startup) throw startupFailure("invalid-origin");
    throw error;
  }
  if (debug.origin === host.origin)
    throw new Error("The Host and debugger must have distinct listeners");
  const url = new URL("json/list", debug);
  const deadline = Date.now() + 12_000;
  let discoveryError;
  let lastTransition;
  do {
    let response;
    try {
      response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(2000) });
    } catch (error) {
      discoveryError = error;
      await delay(120);
      continue;
    }
    if (!response.ok) throw new Error("Installed Studio debugger discovery failed");
    discoveryError = undefined;
    let candidate;
    try {
      candidate = selectInstalledShell(await response.json(), host, debug, matches);
    } catch (error) {
      if (startup) throw startupFailure("invalid-target-list");
      throw error;
    }
    if (candidate) {
      if (!startup) return evaluateShell(candidate, host.origin, probe, args);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        return await evaluateShell(candidate, host.origin, probe, args, remaining);
      } catch (error) {
        if (!error.transient) throw error;
        lastTransition = error;
      }
    }
    await delay(120);
  } while (Date.now() < deadline);
  if (startup) throw lastTransition ?? startupFailure("shell-not-found");
  throw new Error("The installed Studio shell was not found", { cause: discoveryError });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , debugUrl, hostUrl] = process.argv;
  const result = await inspectInstalledShell(debugUrl, hostUrl, inspectInstalledViews);
  console.log(JSON.stringify(result));
}
