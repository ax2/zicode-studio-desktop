import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScheduledSync, scheduledAction } from "./ScheduledSync";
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
it("requires a clean site and existing reviewed commit for writes", () => {
  expect(scheduledAction("check", remote, false)).toBeUndefined();
  expect(scheduledAction("pull", remote, true)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, clean: false }, false)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, state: "diverged" }, false)).toBeUndefined();
  expect(scheduledAction("pull", remote, false)).toBe("pull");
  expect(scheduledAction("both", { ...remote, state: "ahead" }, false)).toBeUndefined();
  expect(scheduledAction("both", { ...remote, state: "ahead", pending: true }, false)).toBe("push");
});
it("retries offline checks and deduplicates remote changes across restart", async () => {
  vi.useFakeTimers();
  localStorage.setItem(
    "studio.blog.schedule.v1:test",
    JSON.stringify({ mode: "check", minutes: 5 }),
  );
  const invoke = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(remote);
  const props = { root: "test", invoke, refresh: vi.fn(), notify: vi.fn(), blocked: false };
  const first = render(<ScheduledSync {...props} />);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(props.notify).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(props.notify).toHaveBeenCalledTimes(2);
  first.unmount();
  const second = render(<ScheduledSync {...props} />);
  await act(() => vi.advanceTimersByTimeAsync(300000));
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(props.notify).toHaveBeenCalledTimes(2);
  second.unmount();
});
