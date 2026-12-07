import { createHabitsApp } from "./HabitsApp";
import type { HabitsOptions } from "./habitsStore";
import { HabitsHttpGateway } from "./habitsStore";
import { createHabitsPluginGateway, type HabitsViewBridge } from "./habitsPluginGateway";

export { createHabitsApp } from "./HabitsApp";
export type { Habit, HabitEntry } from "./habitsLogic";
export { currentStreak, lastDates, toDateKey } from "./habitsLogic";
export type { HabitsOptions } from "./habitsStore";
export { HabitsHttpGateway } from "./habitsStore";
export { createHabitsPluginGateway } from "./habitsPluginGateway";
export type { HabitsViewBridge } from "./habitsPluginGateway";

export function setupHabitsApp(options: HabitsOptions) {
  return createHabitsApp({
    gateway: options.gateway ?? new HabitsHttpGateway(),
    getTarget: options.getTarget,
    notify: options.notify,
  });
}

/** Prepares the existing React view for a capability-backed plugin host. */
export function setupHabitsPluginView(
  options: Omit<HabitsOptions, "gateway"> & { bridge: HabitsViewBridge },
) {
  return createHabitsApp({
    gateway: createHabitsPluginGateway(options.bridge),
    getTarget: options.getTarget,
    notify: options.notify,
  });
}
