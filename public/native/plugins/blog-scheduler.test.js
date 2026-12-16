import { afterEach, expect, it, vi } from "vitest";
import {
  scheduledAction,
  startBlogScheduler,
} from "./blog-scheduler.js";
const remote = {
  local: "a",
  remote: "b",
  branch: "main",
  state: "behind",
  added: 1,
  modified: 1,
  deleted: 1,
  clean: true,
  pending: false,
};
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});
it("requires a clean site for fast-forward and never pushes pending commits", () => {
  expect(scheduledAction("check", remote, false)).toBeUndefined();
  expect(scheduledAction("pull", remote, true)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, clean: false }, false)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, state: "diverged" }, false)).toBeUndefined();
  expect(scheduledAction("pull", remote, false)).toBe("scheduledPull");
  expect(scheduledAction("both", { ...remote, state: "ahead" }, false)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, state: "ahead", pending: true }, false)).toBeUndefined();
});
it("checks both enabled sites from bootstrap and deduplicates after restart", async () => {
  vi.useFakeTimers();
  const sites = ["A", "B"].map((root) => ({ root, mode: "check", minutes: 5 }));
  let online = false;
  const invoke = vi.fn(async ({ action }) => {
    if (action === "listSchedules") return sites;
    if (!online) throw Error("offline");
    return remote;
  });
  const props = { invoke, notify: vi.fn() };
  let stop = startBlogScheduler(props);
  await vi.advanceTimersByTimeAsync(1);
  expect(props.notify).toHaveBeenCalledTimes(2);
  online = true;
  await vi.advanceTimersByTimeAsync(300000);
  expect(props.notify).toHaveBeenCalledTimes(4);
  stop();
  stop = startBlogScheduler(props);
  await vi.advanceTimersByTimeAsync(300000);
  expect(invoke.mock.calls.map(([r]) => r).filter((r) => r.action === "scheduledCheck")).toEqual(
    [...sites, ...sites, ...sites].map(({ root }) => ({ action: "scheduledCheck", site: root })),
  );
  expect(props.notify).toHaveBeenCalledTimes(4);
  stop();
});
