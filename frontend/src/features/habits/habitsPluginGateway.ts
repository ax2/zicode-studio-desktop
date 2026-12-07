import type { Habit, HabitEntry } from "./habitsLogic";
import type { HabitsGateway } from "./habitsStore";

/** The trusted view bridge chooses the plugin, scene and workspace for each call. */
export interface HabitsViewBridge {
  capabilities: {
    invoke(capabilityId: string, input: Record<string, unknown>): Promise<unknown>;
  };
}

/**
 * The four operations are intentionally narrow. This gateway does not provide
 * filesystem, network, or caller-selected workspace access to the view.
 * A Host-backed, authorized package capability is still required for each ID.
 */
export function createHabitsPluginGateway(bridge: HabitsViewBridge): HabitsGateway {
  return {
    list: async () => (await bridge.capabilities.invoke("habits.list", {})) as {
      habits: Habit[];
      entries: HabitEntry[];
    },
    upsert: async (_scope, habit) =>
      (await bridge.capabilities.invoke("habits.upsert", {
        ...(habit.id === undefined ? {} : { id: habit.id }),
        name: habit.name,
        emoji: habit.emoji,
        color: habit.color,
      })) as { habit: Habit },
    toggle: async (_scope, habitId, date) =>
      (await bridge.capabilities.invoke("habits.toggle", { habitId, date })) as {
        entry: HabitEntry | null;
      },
    remove: async (_scope, habitId) =>
      (await bridge.capabilities.invoke("habits.remove", { habitId })) as { removed: boolean },
  };
}
