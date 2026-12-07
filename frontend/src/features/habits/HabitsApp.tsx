import { type KeyboardEvent, useEffect, useMemo, useState } from "react";
import type { Root } from "react-dom/client";
import { FirstRunGuide } from "../../shared/FirstRunGuide";
import { t } from "../../shared/i18n";
import { mountPluginSurface } from "../../shared/reactMount.js";
import { currentStreak, lastDates, toDateKey } from "./habitsLogic";
import {
  createHabitsStore,
  createHabitsStoreWithGateway,
  type HabitsGateway,
  type HabitsOptions,
  type HabitsStore,
} from "./habitsStore";

export type HabitsAppApi = {
  renderNavigation(container: HTMLElement): void;
  renderContent(container: HTMLElement): void;
  deactivate(): void;
  destroy(): void;
  handlesCommand(commandId: string): boolean;
  executeCommand(): void;
  refresh(): Promise<void>;
  setTarget(): Promise<void>;
};

const EMOJIS = ["✅", "📖", "🏃", "🧘", "💧", "🥗", "💪", "🎯", "😴", "✍️", "🎨", "🧹"];
const COLORS = ["#4f8cff", "#2bb673", "#e0a63f", "#c15f9f", "#8a63d2", "#ef6a6a"];

function HabitsNav() {
  return <nav className="habits-nav" aria-label={t("Habits")} />;
}

export function HabitsMain({
  store,
  confirmDelete,
  guideStorage,
}: {
  store: HabitsStore;
  confirmDelete?: HabitsOptions["confirmDelete"];
  guideStorage?: Storage | null;
}) {
  const habits = store((state) => state.habits);
  const entries = store((state) => state.entries);
  const busy = store((state) => state.busy);
  const error = store((state) => state.error);
  const draftName = store((state) => state.draftName);
  const draftEmoji = store((state) => state.draftEmoji);
  const draftColor = store((state) => state.draftColor);
  const editingId = store((state) => state.editingId);

  useEffect(() => {
    void store.getState().load();
  }, [store]);

  const [weekOffset, setWeekOffset] = useState(0);
  const dates = useMemo(() => lastDates(7, weekOffset), [weekOffset]);
  const todayKey = useMemo(() => toDateKey(new Date()), []);
  const done = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const entry of entries) {
      const set = map.get(entry.habitId) ?? new Set<string>();
      set.add(entry.date);
      map.set(entry.habitId, set);
    }
    return map;
  }, [entries]);

  // Opaque plugin frames deliberately omit allow-forms. Dispatch from the
  // user gesture instead of depending on browser form submission.
  const enter = (event: KeyboardEvent<HTMLInputElement>, action: () => Promise<void>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return;
    event.preventDefault();
    void action();
  };

  return (
    <div className="habits-main">
      <header className="habits-header">
        <h1>{t("Habit Tracker")}</h1>
        <p>{t("Track your daily habits and keep a streak.")}</p>
      </header>

      <FirstRunGuide
        storageKey="habits"
        storage={guideStorage}
        title={t("Build daily habits")}
        steps={[
          t("Add a habit with a name, emoji, and color."),
          t("Mark it done each day."),
          t("Keep your streak and review history."),
        ]}
        ctaLabel={t("Add a habit")}
        onCta={() => document.querySelector<HTMLElement>(".habits-name-input")?.focus()}
      />

      <section className="ui-card habits-composer">
        <form
          className="habits-composer-row"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy && draftName.trim()) void store.getState().addHabit();
          }}
        >
          <input
            className="habits-name-input"
            value={draftName}
            placeholder={t("Habit name")}
            aria-label={t("Habit name")}
            onChange={(event) => store.getState().setDraft({ draftName: event.target.value })}
            onKeyDown={(event) => enter(event, () => store.getState().addHabit())}
          />
          <button
            type="submit"
            className="ui-button ui-button--primary ui-button--sm"
            disabled={busy || !draftName.trim()}
            onClick={(event) => {
              event.preventDefault();
              void store.getState().addHabit();
            }}
          >
            {t("Add habit")}
          </button>
        </form>
        <div className="habits-pickers">
          <div className="habits-picker" role="radiogroup" aria-label={t("Habit emoji")}>
            {EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className={`habits-emoji${draftEmoji === emoji ? " is-active" : ""}`}
                aria-pressed={draftEmoji === emoji}
                onClick={() => store.getState().setDraft({ draftEmoji: emoji })}
              >
                {emoji}
              </button>
            ))}
          </div>
          <div className="habits-picker" role="radiogroup" aria-label={t("Habit color")}>
            {COLORS.map((color, index) => (
              <button
                key={color}
                type="button"
                className={`habits-color${draftColor === color ? " is-active" : ""}`}
                aria-pressed={draftColor === color}
                aria-label={`${t("Habit color")} ${index + 1}`}
                title={color}
                style={{ background: color }}
                onClick={() => store.getState().setDraft({ draftColor: color })}
              />
            ))}
          </div>
        </div>
        {error ? (
          <p className="idphoto-error" role="alert">
            {error}
          </p>
        ) : null}
      </section>

      <section className="ui-card habits-list">
        {habits.length > 0 ? (
          <>
            <div className="habits-history-nav">
              <button
                type="button"
                className="ui-button ui-button--ghost ui-button--sm"
                aria-label={t("Previous week")}
                onClick={() => setWeekOffset((offset) => offset + 7)}
              >
                ←
              </button>
              <span className="habits-history-range">
                {dates[dates.length - 1]} – {dates[0]}
              </span>
              <button
                type="button"
                className="ui-button ui-button--ghost ui-button--sm"
                aria-label={t("Next week")}
                disabled={weekOffset === 0}
                onClick={() => setWeekOffset((offset) => Math.max(0, offset - 7))}
              >
                →
              </button>
            </div>
            <ul className="habits-items">
              {habits.map((habit) => {
                const streak = currentStreak(entries, habit.id);
                const habitDates = done.get(habit.id) ?? new Set<string>();
                const editing = editingId === habit.id;
                return (
                  <li key={habit.id} className="habits-item">
                    {editing ? (
                      <form
                        className="habits-edit"
                        onSubmit={(event) => {
                          event.preventDefault();
                          if (!busy && draftName.trim()) void store.getState().saveEdit();
                        }}
                      >
                        <input
                          className="habits-name-input"
                          value={draftName}
                          aria-label={t("Habit name")}
                          onChange={(event) =>
                            store.getState().setDraft({ draftName: event.target.value })
                          }
                          onKeyDown={(event) => enter(event, () => store.getState().saveEdit())}
                        />
                        <div
                          className="habits-picker"
                          role="radiogroup"
                          aria-label={t("Habit emoji")}
                        >
                          {EMOJIS.map((emoji) => (
                            <button
                              key={emoji}
                              type="button"
                              className={`habits-emoji${draftEmoji === emoji ? " is-active" : ""}`}
                              aria-pressed={draftEmoji === emoji}
                              onClick={() => store.getState().setDraft({ draftEmoji: emoji })}
                            >
                              {emoji}
                            </button>
                          ))}
                        </div>
                        <div
                          className="habits-picker"
                          role="radiogroup"
                          aria-label={t("Habit color")}
                        >
                          {COLORS.map((color) => (
                            <button
                              key={color}
                              type="button"
                              className={`habits-color${draftColor === color ? " is-active" : ""}`}
                              aria-pressed={draftColor === color}
                              style={{ background: color }}
                              onClick={() => store.getState().setDraft({ draftColor: color })}
                            />
                          ))}
                        </div>
                        <div className="habits-edit-actions">
                          <button
                            type="submit"
                            className="ui-button ui-button--primary ui-button--sm"
                            disabled={busy || !draftName.trim()}
                            onClick={(event) => {
                              event.preventDefault();
                              void store.getState().saveEdit();
                            }}
                          >
                            {t("Save")}
                          </button>
                          <button
                            type="button"
                            className="ui-button ui-button--ghost ui-button--sm"
                            onClick={() => store.getState().cancelEdit()}
                          >
                            {t("Cancel")}
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div className="habits-item-head">
                        <span className="habits-item-icon" style={{ background: habit.color }}>
                          {habit.emoji}
                        </span>
                        <span className="habits-item-name">{habit.name}</span>
                        <span className="habits-item-streak">
                          {t("{streak}-day streak").replace("{streak}", String(streak))}
                        </span>
                        <button
                          type="button"
                          className="ui-button ui-button--ghost ui-button--sm"
                          aria-label={`${t("Edit")} ${habit.name}`}
                          onClick={() => store.getState().startEdit(habit)}
                        >
                          {t("Edit")}
                        </button>
                        <button
                          type="button"
                          className="ui-button ui-button--ghost ui-button--sm habits-delete"
                          aria-label={`${t("Delete")} ${habit.name}`}
                          onClick={async () => {
                            if (
                              await (confirmDelete ?? globalThis.confirm?.bind(globalThis))?.(
                                t("Delete this habit and its history? This cannot be undone."),
                              )
                            ) {
                              void store.getState().remove(habit.id);
                            }
                          }}
                        >
                          {t("Delete")}
                        </button>
                      </div>
                    )}
                    {!editing ? (
                      <div className="habits-grid">
                        {dates.map((date) => {
                          const checked = habitDates.has(date);
                          const isToday = date === todayKey;
                          return (
                            <button
                              key={date}
                              type="button"
                              className={`habits-day${checked ? " is-done" : ""}${isToday ? " is-today" : ""}`}
                              aria-pressed={checked}
                              aria-label={`${date} ${checked ? t("Done") : t("Not done")}`}
                              title={`${date} · ${checked ? t("Done") : t("Not done")}`}
                              style={checked ? { background: habit.color } : undefined}
                              onClick={() => void store.getState().toggle(habit.id, date)}
                            />
                          );
                        })}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <p className="idphoto-result-empty">{t("No habits yet")}</p>
        )}
      </section>
    </div>
  );
}

export function createHabitsApp(options: HabitsOptions): HabitsAppApi {
  return createHabitsAppFromStore(options, createHabitsStore(options));
}

export function createHabitsAppWithGateway(
  options: HabitsOptions & { gateway: HabitsGateway },
): HabitsAppApi {
  return createHabitsAppFromStore(options, createHabitsStoreWithGateway(options));
}

function createHabitsAppFromStore(options: HabitsOptions, store: HabitsStore): HabitsAppApi {
  let navRoot: Root | null = null;
  let contentRoot: Root | null = null;
  let active = false;
  return {
    renderNavigation(container) {
      navRoot = mountPluginSurface(container, <HabitsNav />, navRoot);
    },
    renderContent(container) {
      active = true;
      contentRoot = mountPluginSurface(
        container,
        <HabitsMain
          store={store}
          confirmDelete={options.confirmDelete}
          guideStorage={options.guideStorage}
        />,
        contentRoot,
      );
    },
    deactivate() {
      active = false;
    },
    destroy() {
      active = false;
      navRoot?.unmount();
      contentRoot?.unmount();
      navRoot = null;
      contentRoot = null;
    },
    handlesCommand(commandId) {
      return commandId === "habits.open";
    },
    executeCommand() {},
    refresh() {
      return store.getState().load();
    },
    setTarget() {
      store.getState().resetScope();
      return active ? store.getState().load() : Promise.resolve();
    },
  };
}
