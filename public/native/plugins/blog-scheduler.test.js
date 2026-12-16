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

it("keeps both sites on schedule when one receipt cannot be persisted", async () => {
  vi.useFakeTimers();
  const sites = ["A", "B"].map(root => ({ root, mode: "check", minutes: 5 }));
  let full = true;
  const storage = {
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => {
      if (full && key === "studio.blog.receipt:A") throw new DOMException("Storage full", "QuotaExceededError");
      localStorage.setItem(key, value);
    },
  };
  const invoke = vi.fn(async ({ action }) => action === "listSchedules" ? sites : remote);
  const notify = vi.fn();
  const events = new EventTarget();
  const receipt = vi.fn();
  events.addEventListener("studio:blog-receipt", receipt);
  const checkRoots = () => invoke.mock.calls.filter(([item]) => item.action === "scheduledCheck").map(([item]) => item.site);
  const stop = startBlogScheduler({ invoke, notify, events, storage });
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(checkRoots()).toEqual(["A", "B"]);
    expect(receipt.mock.calls.map(([event]) => event.detail.root)).toEqual(["A", "B"]);
    expect(receipt.mock.calls[0][0].detail).toMatchObject({ persistent: false, message: expect.stringContaining("+1 ~1 −1") });
    expect(receipt.mock.calls[1][0].detail.persistent).toBe(true);
    expect(localStorage.getItem("studio.blog.receipt:A")).toBeNull();
    expect(localStorage.getItem("studio.blog.receipt:B")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(299_999);
    expect(checkRoots()).toEqual(["A", "B", "A", "B"]);
    expect(notify).toHaveBeenCalledTimes(2);
    full = false;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(checkRoots()).toEqual(["A", "B", "A", "B", "A", "B"]);
    expect(localStorage.getItem("studio.blog.receipt:A")).not.toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
  } finally {
    stop();
  }
});

it("ignores an in-flight check when its schedule is turned off and checks the remaining sites immediately", async () => {
  vi.useFakeTimers();
  let sites = [
    { root: "A", mode: "pull", minutes: 5 },
    { root: "B", mode: "check", minutes: 5 },
  ];
  let completeOldCheck;
  const oldCheck = new Promise(resolve => { completeOldCheck = resolve; });
  const invoke = vi.fn(async ({ action, site }) => {
    if (action === "listSchedules") return sites;
    if (action === "scheduledCheck") return site === "A" ? oldCheck : remote;
    throw new Error("Disabled schedule cannot pull");
  });
  const events = new EventTarget();
  const notify = vi.fn();
  const stop = startBlogScheduler({ invoke, notify, events });
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenLastCalledWith({ action: "scheduledCheck", site: "A" });
    sites = [sites[1]];
    events.dispatchEvent(new Event("studio:blog-schedule-changed"));
    completeOldCheck(remote);
    await vi.advanceTimersByTimeAsync(1);

    expect(invoke.mock.calls.map(([request]) => request)).toEqual([
      { action: "listSchedules" },
      { action: "scheduledCheck", site: "A" },
      { action: "listSchedules" },
      { action: "scheduledCheck", site: "B" },
    ]);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("B · "));
    expect(localStorage.getItem("studio.blog.receipt:A")).toBeNull();
    expect(localStorage.getItem("studio.blog.receipt:B")).not.toBeNull();
  } finally {
    stop();
  }
});

it("refreshes the visible site if a pull already completed, without saving an obsolete schedule receipt", async () => {
  vi.useFakeTimers();
  let sites = [{ root: "A", mode: "pull", minutes: 5 }];
  let completePull;
  const pendingPull = new Promise(resolve => { completePull = resolve; });
  const invoke = vi.fn(async ({ action }) => {
    if (action === "listSchedules") return sites;
    if (action === "scheduledCheck") return remote;
    return pendingPull;
  });
  const events = new EventTarget();
  const synced = vi.fn();
  events.addEventListener("studio:blog-synced", synced);
  const notify = vi.fn();
  const stop = startBlogScheduler({ invoke, notify, events });
  try {
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenLastCalledWith({ action: "scheduledPull", site: "A" });
    sites = [];
    events.dispatchEvent(new Event("studio:blog-schedule-changed"));
    completePull({ root: "A" });
    await vi.advanceTimersByTimeAsync(1);

    expect(synced).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { root: "A", site: { root: "A" } } }));
    expect(invoke).toHaveBeenLastCalledWith({ action: "listSchedules" });
    expect(localStorage.getItem("studio.blog.receipt:A")).toBeNull();
    expect(notify).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});
