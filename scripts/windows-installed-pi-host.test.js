// @vitest-environment node

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const source = readFileSync(new URL("./windows-installed-pi-host.mjs", import.meta.url), "utf8");
const inspectPiRuntime = source.slice(
  source.indexOf("async function inspectPiRuntime"),
  source.indexOf("const [debuggerOrigin"),
);

// The real CDP evaluator also serializes the probe without its module scope.
function inspect(start, tick) {
  const location = new URL("http://127.0.0.1:57620/");
  const window = { ...start };
  window.top = window;
  let now = 0;
  return runInNewContext(`(${inspectPiRuntime})()`, {
    location,
    window,
    performance: { now: () => now },
    setTimeout(resolve, ms) {
      now += ms;
      tick?.(window, location);
      resolve();
    },
    clearTimeout() {},
  });
}

const native = { __TAURI_INTERNALS__: { invoke() {} } };

it("waits for the application adapter without returning desktop credentials", async () => {
  const result = await inspect({ ...native, __zicodeDesktopToken: "fixture" }, (window) => {
    window.__zicodeHostFetch = () => {};
  });
  // The isolated VM has no module loader. Reaching imports proves readiness.
  expect(result).toEqual({
    error: "Installed Pi Host probe failed during workspace module loading",
  });
});

it.each([
  [{}, "native bridge"],
  [native, "desktop identity"],
  [{ ...native, __zicodeDesktopToken: "fixture" }, "Host adapter"],
])("times out with a fixed stage for a missing shell dependency", async (start, field) => {
  expect(await inspect(start)).toEqual({ error: `Studio startup missing ${field}` });
});

it("stops on a different loopback origin during initialization", async () => {
  expect(
    await inspect({}, (_, location) => {
      location.port = "57621";
    }),
  ).toEqual({
    error: "Studio origin changed during startup",
  });
});
