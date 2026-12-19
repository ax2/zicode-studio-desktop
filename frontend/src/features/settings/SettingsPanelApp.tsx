import { UpdatesTab } from "./UpdatesTab";
import { SettingsToggle } from "./SettingsToggle";
import { SystemInfoTab } from "./SystemInfoTab";
import { getLocale, setLocale, supportedLocales } from "i18n";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { applyTheme, getCurrentTheme, themes } from "themes";
import { t } from "../../shared/i18n";
import { Select } from "../../shared/Select";
import {
  type ChatTemplate,
  createTemplateId,
  exportCustomTemplates,
  importCustomTemplates,
  loadCustomTemplates,
  saveCustomTemplates,
} from "../chat/chatTemplates";

import { DesktopIntegrationSettings } from "./DesktopIntegrationSettings";
import { type BackupStore, formatBackupSize, hasRestorableBackupMetadata } from "./backupStore";
import { ConfigTab } from "./ConfigTab";
import { CostDashboardTab } from "./CostDashboardTab";
import type { ConfigStore } from "./configStore";
import type { CostDashboardStore } from "./costDashboardStore";
import { SETTINGS_TABS, type SettingsTabKey } from "./logic";
import type { MemoryStore } from "./memoryStore";
import { PackageBrowseTab } from "./PackageBrowseTab";
import type { PackageBrowseStore } from "./packageBrowseStore";
import { RemoteAccessTab } from "./RemoteAccessTab";
import type { RemoteAccessStore } from "./remoteAccessStore";
import type { SettingsWidgetsStore } from "./settingsWidgetsStore";
import { useStoragePersistenceState } from "./storagePersistenceStore";
import type { SettingsStore } from "./store";
import { useTaskNotificationsState } from "./taskNotificationsStore";

export interface SettingsController {
  configStore: ConfigStore;
  memoryStore: MemoryStore;
  remoteAccessStore: RemoteAccessStore;
  backupStore: BackupStore;
  costDashboardStore: CostDashboardStore;
  packageBrowseStore: PackageBrowseStore;
  widgetsStore: SettingsWidgetsStore;
  getWorkspaceId?: () => string | undefined;
  getSceneId?: () => string;
  loadForTab(tab: SettingsTabKey): void;
  wireVanilla(): void;
  reloadVisibleConfiguration(): void;
  setTarget(target: unknown): void;
}

export function SettingsApp({
  store,
  controller,
}: {
  store: SettingsStore;
  controller: SettingsController;
}) {
  const open = store((state) => state.open);
  const embedded = store((state) => state.embedded);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && store.getState().open) {
        store.getState().closeSettings();
      }
    };
    const onHash = () => store.getState().restoreFromHash();
    const onConfigGatewayReady = () => controller.reloadVisibleConfiguration();
    window.addEventListener("keydown", onKey);
    window.addEventListener("hashchange", onHash);
    window.addEventListener("picot-config-gateway-ready", onConfigGatewayReady);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("picot-config-gateway-ready", onConfigGatewayReady);
    };
  }, [store, controller]);

  if (embedded) return null;
  return (
    <>
      <div className="settings-overlay hidden" id="settings-overlay" />
      <div className={`settings-panel${open ? "" : " hidden"}`} id="settings-panel">
        <SettingsNav store={store} />
        <SettingsContent store={store} controller={controller} />
      </div>
    </>
  );
}

export function SettingsNav({ store }: { store: SettingsStore }) {
  const activeTab = store((state) => state.activeTab);
  const navigateTab = store((state) => state.navigateTab);
  return (
    <nav className="settings-nav" aria-label={t("Settings")}>
      {SETTINGS_TABS.map((tab) => (
        <button
          key={tab.key}
          type="button"
          className={`settings-nav-item${activeTab === tab.key ? " active" : ""}`}
          aria-current={activeTab === tab.key ? "page" : undefined}
          data-settings-tab={tab.key}
          onClick={() => navigateTab(tab.key)}
        >
          {t(tab.label)}
        </button>
      ))}
    </nav>
  );
}

export function SettingsContent({
  store,
  controller,
}: {
  store: SettingsStore;
  controller: SettingsController;
}) {
  const activeTab = store((state) => state.activeTab);
  const open = store((state) => state.open);
  const embedded = store((state) => state.embedded);
  const toolsOnly = controller.widgetsStore((state) => state.toolsOnly);

  useEffect(() => {
    // Every mount creates a fresh React-owned DOM subtree. The vanilla
    // sub-panels (scene profiles, toggles, thinking effort, configuration,
    // remote access, package browse) bind by element id, so they must be
    // re-wired against the newly mounted elements.
    controller.wireVanilla();
  }, [controller]);

  useEffect(() => {
    if (!open && !embedded) return;
    controller.loadForTab(activeTab);
  }, [activeTab, open, embedded, controller]);

  return (
    <section className="settings-content">
      <div
        className={`settings-tab${activeTab === "general" ? " active" : ""}`}
        data-settings-panel="general"
      >
        <GeneralTab store={store} widgets={controller.widgetsStore} controller={controller} />
      </div>
      <div className={`settings-tab${activeTab === "updates" ? " active" : ""}`} data-settings-panel="updates">
        <UpdatesTab store={store} widgets={controller.widgetsStore} />
      </div>
      <div className={`settings-tab${activeTab === "system" ? " active" : ""}`} data-settings-panel="system">
        {activeTab === "system" && <SystemInfoTab />}
      </div>
      <div
        className={`settings-tab${activeTab === "extensions" ? " active" : ""}`}
        data-settings-panel="extensions"
      >
        <PackageBrowseTab store={controller.packageBrowseStore} />
      </div>
      <div
        className={`settings-tab${activeTab === "usage" ? " active" : ""}`}
        data-settings-panel="usage"
      >
        <CostDashboardTab
          store={controller.costDashboardStore}
          onRetry={() => controller.loadForTab("usage")}
        />
      </div>
      <div
        className={`settings-tab${activeTab === "configuration" ? " active" : ""}`}
        data-settings-panel="configuration"
      >
        <ConfigTab store={controller.configStore} toolsOnly={toolsOnly} />
      </div>
      <div
        className={`settings-tab${activeTab === "remote-access" ? " active" : ""}`}
        data-settings-panel="remote-access"
      >
        <div id="settings-remote-access">
          <RemoteAccessTab store={controller.remoteAccessStore} />
        </div>
      </div>
      <chat-settings-panel
        className={`settings-tab${activeTab === "chat" ? " active" : ""}`}
        data-settings-panel="chat"
      />

    </section>
  );
}

function AppearancePreferences() {
  const [localeTick, setLocaleTick] = useState(0);
  useEffect(() => {
    const onLocaleChanged = () => setLocaleTick((value) => value + 1);
    window.addEventListener("zicode:locale-changed", onLocaleChanged);
    return () => window.removeEventListener("zicode:locale-changed", onLocaleChanged);
  }, []);
  void localeTick;
  const currentTheme = getCurrentTheme();
  const locale = getLocale();
  const [themeId, setThemeId] = useState(currentTheme);
  const themeOptions = Object.entries(
    themes as Record<string, { name: Record<string, string> }>,
  ).map(([id, theme]) => ({
    value: id,
    label: theme.name[locale] || theme.name.en,
  }));
  const languageOptions = Object.entries(supportedLocales).map(([id, name]) => ({
    value: id,
    label: String(name),
  }));
  return (
    <section className="settings-section settings-general-group" aria-labelledby="settings-appearance-title">
      <h2 className="settings-section-title" id="settings-appearance-title">{t("Appearance")}</h2>
      <div className="settings-row">
        <span className="settings-label">{t("Theme")}</span>
        <Select
          id="theme-select"
          value={themeId}
          options={themeOptions}
          label={t("Theme")}
          className="settings-preference-select"
          onChange={(value) => {
            applyTheme(value);
            setThemeId(value);
          }}
        />
      </div>
      <div className="settings-row">
        <span className="settings-label">{t("Language")}</span>
        <Select
          id="language-select"
          value={locale}
          options={languageOptions}
          label={t("Language")}
          className="settings-preference-select"
          onChange={(value) => setLocale(value)}
        />
      </div>
    </section>
  );
}

function MemorySection({ memory }: { memory: MemoryStore }) {
  const entries = memory((state) => state.entries);
  const enabled = memory((state) => state.enabled);
  const loading = memory((state) => state.loading);
  const error = memory((state) => state.error);
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void memory.getState().load();
  }, [memory]);

  const flash = (message: string) => {
    setNotice(message);
    window.setTimeout(() => {
      setNotice((current) => (current === message ? "" : current));
    }, 4000);
  };

  const submit = async () => {
    if (adding || loading || !draft.trim()) return;
    setAdding(true);
    try {
      if (await memory.getState().add(draft)) {
        setDraft((current) => current === draft ? "" : current);
      }
    } finally {
      setAdding(false);
    }
  };

  const exportMemory = () => {
    const payload = JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        entries: entries.map((entry) => ({ text: entry.text })),
      },
      null,
      2,
    );
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `zicode-memory-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
    flash(t("Memory exported"));
  };

  const importMemory = async (file: File | null) => {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as { entries?: unknown })?.entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      const clean = list
        .map((entry) =>
          typeof entry === "string" ? { text: entry } : (entry as { text?: unknown }),
        )
        .filter((entry) => typeof entry.text === "string");
      if (clean.length === 0) {
        flash(t("No memory entries found in this file"));
        return;
      }
      const added = await memory.getState().importEntries(clean as Array<{ text: string }>);
      flash(
        added > 0
          ? t("Imported {count} entries").replace("{count}", String(added))
          : t("No new memory entries to import"),
      );
    } catch {
      flash(t("Could not import memory: invalid JSON"));
    }
  };

  return (
    <details className="settings-section settings-general-group settings-general-disclosure" id="memory-section">
      <summary><h2 className="settings-section-title">{t("Memory")}</h2></summary>
      <p className="settings-description">
        {t(
          "Remember your preferences and facts; entries are injected into new messages unless disabled.",
        )}
      </p>
      <div className="settings-row">
        <span className="settings-label">{t("Use memory")}</span>
        <SettingsToggle
          id="toggle-memory"
          enabled={enabled}
          ariaLabel={t("Use memory")}
          onChange={() => void memory.getState().setEnabled(!enabled)}
        />
      </div>
      {error ? (
        <p className="settings-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="memory-composer">
        <input
          className="ui-input"
          value={draft}
          placeholder={t("e.g. I prefer concise Chinese replies")}
          aria-label={t("New memory entry")}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) submit();
          }}
        />
        <button
          type="button"
          className="ui-button ui-button--primary ui-button--sm"
          disabled={!draft.trim() || loading || adding}
          onClick={submit}
        >
          {t("Add")}
        </button>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: ARIA group pattern preserved from the settings toolbar */}
      <div className="memory-actions" role="group" aria-label={t("Memory transfer")}>
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--sm"
          disabled={entries.length === 0}
          onClick={exportMemory}
        >
          {t("Export memory")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--sm"
          onClick={() => fileRef.current?.click()}
        >
          {t("Import memory")}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="memory-file-input"
          style={{ display: "none" }}
          onChange={(event) => {
            void importMemory(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
      </div>
      {notice ? (
        <p className="settings-description memory-notice" role="status">
          {notice}
        </p>
      ) : null}
      {entries.length === 0 ? (
        <p className="settings-description">{t("No memory entries yet")}</p>
      ) : (
        <ul className="memory-list">
          {entries.map((entry) => (
            <li key={entry.id} className="memory-item">
              {editingId === entry.id ? (
                <>
                  <input
                    className="ui-input"
                    value={editText}
                    aria-label={t("Edit memory entry")}
                    onChange={(event) => setEditText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        void memory.getState().update(entry.id, editText);
                        setEditingId(null);
                      } else if (event.key === "Escape") {
                        setEditingId(null);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="ui-button ui-button--primary ui-button--sm"
                    disabled={!editText.trim()}
                    onClick={() => {
                      void memory.getState().update(entry.id, editText);
                      setEditingId(null);
                    }}
                  >
                    {t("Save")}
                  </button>
                  <button
                    type="button"
                    className="ui-button ui-button--ghost ui-button--sm"
                    onClick={() => setEditingId(null)}
                  >
                    {t("Cancel")}
                  </button>
                </>
              ) : (
                <>
                  <span className="memory-item-text">{entry.text}</span>
                  <button
                    type="button"
                    className="ui-button ui-button--ghost ui-button--sm"
                    onClick={() => {
                      setEditingId(entry.id);
                      setEditText(entry.text);
                    }}
                  >
                    {t("Edit")}
                  </button>
                  <button
                    type="button"
                    className="ui-button ui-button--danger ui-button--sm"
                    onClick={() => void memory.getState().remove(entry.id)}
                  >
                    {t("Delete")}
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

function TemplateSection() {
  const [templates, setTemplates] = useState<ChatTemplate[]>(() => loadCustomTemplates());
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("📝");
  const [prompt, setPrompt] = useState("");
  const [notice, setNotice] = useState("");
  const [formError, setFormError] = useState("");
  const transferFileRef = useRef<HTMLInputElement | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const openedFrom = useRef<HTMLButtonElement | null>(null);

  useLayoutEffect(() => {
    if (formOpen) {
      nameInput.current?.focus();
      return;
    }
    const button = openedFrom.current;
    openedFrom.current = null;
    if (button) (button.isConnected ? button : addButton.current)?.focus();
  }, [formOpen]);

  const resetForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setName("");
    setIcon("📝");
    setPrompt("");
    setNotice("");
    setFormError("");
  };

  const closeForm = () => {
    if (!formRef.current?.contains(document.activeElement)) openedFrom.current = null;
    resetForm();
  };

  const startNew = (button: HTMLButtonElement) => {
    resetForm();
    openedFrom.current = button;
    setFormOpen(true);
  };

  const startEdit = (template: ChatTemplate, button: HTMLButtonElement) => {
    if (formOpen) nameInput.current?.focus();
    openedFrom.current = button;
    setEditingId(template.id);
    setName(template.label);
    setIcon(template.icon);
    setPrompt(template.prompt);
    setNotice("");
    setFormError("");
    setFormOpen(true);
  };

  const commit = () => {
    const label = name.trim();
    const promptText = prompt.trim();
    const iconText = icon.trim() || "📝";
    if (!label || !promptText) {
      setFormError(t("Template name and prompt are required"));
      return;
    }
    const next = editingId
      ? templates.map((template) =>
          template.id === editingId
            ? { ...template, label, icon: iconText, prompt: promptText }
            : template,
        )
      : [...templates, { id: createTemplateId(), label, icon: iconText, prompt: promptText }];
    saveCustomTemplates(next);
    setTemplates(next);
    closeForm();
  };

  const remove = (id: string) => {
    const next = templates.filter((template) => template.id !== id);
    saveCustomTemplates(next);
    setTemplates(next);
  };

  const exportTemplates = () => {
    const payload = exportCustomTemplates();
    const blob = new Blob([payload], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `zicode-templates-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setNotice(t("Templates exported"));
  };

  const importTemplates = async (file: File | null) => {
    if (!file) return;
    try {
      const result = importCustomTemplates(await file.text());
      setTemplates(loadCustomTemplates());
      if (result.added === 0 && result.skipped === 0) {
        setNotice(t("No templates found in this file"));
      } else if (result.added === 0) {
        setNotice(t("No new templates to import"));
      } else {
        setNotice(
          result.skipped > 0
            ? t("Imported {count} templates, skipped {skipped} existing")
                .replace("{count}", String(result.added))
                .replace("{skipped}", String(result.skipped))
            : t("Imported {count} templates").replace("{count}", String(result.added)),
        );
      }
    } catch {
      setNotice(t("Could not import templates: invalid JSON"));
    }
  };

  return (
    <details className="settings-section settings-general-group settings-general-disclosure" id="chat-templates-section">
      <summary><h2 className="settings-section-title">{t("Conversation templates")}</h2></summary>
      <p className="settings-description">
        {t(
          "Starter prompts shown on the welcome screen. Built-in templates always stay available.",
        )}
      </p>
      {templates.length === 0 ? (
        <p className="settings-empty-hint">{t("No custom templates yet")}</p>
      ) : (
        <ul className="settings-template-list">
          {templates.map((template) => (
            <li key={template.id} className="settings-template-row" data-template-id={template.id}>
              <span className="settings-template-icon" aria-hidden="true">
                {template.icon}
              </span>
              <span className="settings-template-copy">
                <span className="settings-template-name">{template.label}</span>
                <span className="settings-template-prompt">{template.prompt}</span>
              </span>
              <button
                type="button"
                className="ui-button ui-button--ghost ui-button--sm"
                aria-label={`${t("Edit template")} ${template.label}`}
                onClick={(event) => startEdit(template, event.currentTarget)}
              >
                {t("Edit")}
              </button>
              <button
                type="button"
                className="ui-button ui-button--danger ui-button--sm"
                aria-label={`${t("Delete template")} ${template.label}`}
                onClick={() => remove(template.id)}
              >
                {t("Delete")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: ARIA group pattern preserved from the settings toolbar */}
      <div
        className="settings-template-actions settings-template-transfer"
        role="group"
        aria-label={t("Template transfer")}
      >
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--sm"
          disabled={templates.length === 0}
          onClick={exportTemplates}
        >
          {t("Export templates")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--sm"
          onClick={() => transferFileRef.current?.click()}
        >
          {t("Import templates")}
        </button>
        <input
          ref={transferFileRef}
          type="file"
          accept="application/json,.json"
          className="settings-template-file-input"
          style={{ display: "none" }}
          onChange={(event) => {
            void importTemplates(event.target.files?.[0] ?? null);
            event.target.value = "";
          }}
        />
      </div>
      {notice ? (
        <p className="settings-description memory-notice" role="status">
          {notice}
        </p>
      ) : null}
      {formOpen ? (
        <div className="settings-template-form" ref={formRef}>
          <div className="settings-row">
            <span className="settings-label">{t("Template name")}</span>
            <input
              className="ui-input"
              ref={nameInput}
              value={name}
              aria-label={t("Template name")}
              placeholder={t("e.g. Weekly review")}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="settings-row">
            <span className="settings-label">{t("Emoji icon (optional)")}</span>
            <input
              className="ui-input settings-template-icon-input"
              value={icon}
              aria-label={t("Emoji icon (optional)")}
              onChange={(event) => setIcon(event.target.value)}
            />
          </div>
          <div className="settings-row">
            <span className="settings-label">{t("Template prompt")}</span>
            <textarea
              className="settings-template-textarea"
              rows={3}
              value={prompt}
              aria-label={t("Template prompt")}
              placeholder={t("What should Pi do with this template?")}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          {formError ? (
            <p className="settings-error" role="alert">
              {formError}
            </p>
          ) : null}
          <div className="settings-template-actions">
            <button type="button" className="ui-button ui-button--primary" onClick={commit}>
              {t("Save template")}
            </button>
            <button type="button" className="ui-button ui-button--ghost" onClick={closeForm}>
              {t("Cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="ui-button ui-button--secondary"
          id="add-chat-template"
          ref={addButton}
          onClick={(event) => startNew(event.currentTarget)}
        >
          {t("Add custom template")}
        </button>
      )}
    </details>
  );
}

function ThinkingEffortControl({
  widgets,
  level,
}: {
  widgets: SettingsWidgetsStore;
  level: string;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<HTMLSpanElement | null>(null);
  const levels = ["off", "minimal", "low", "medium", "high"];
  useEffect(() => {
    const track = trackRef.current;
    const marker = markerRef.current;
    const active = track?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    if (track && marker && active) {
      const thumbOffset = active.offsetLeft + (active.offsetWidth - marker.offsetWidth) / 2;
      marker.style.left = `${thumbOffset}px`;
      marker.dataset.level = level;
    }
  }, [level]);
  return (
    <div
      className="thinking-effort"
      id="thinking-effort"
      role="radiogroup"
      aria-label={t("Thinking effort")}
      onKeyDown={(event) => {
        const index = levels.indexOf(level);
        let nextIndex = index;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          event.preventDefault();
          nextIndex = (index + 1) % levels.length;
        } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          event.preventDefault();
          nextIndex = (index - 1 + levels.length) % levels.length;
        } else {
          return;
        }
        void widgets.getState().setThinkingLevel(levels[nextIndex]);
      }}
    >
      <div className="thinking-effort-ends">
        <span>{t("Faster")}</span>
        <span className="thinking-effort-name" id="thinking-effort-name">
          {t(level)}
        </span>
        <span>{t("Smarter")}</span>
      </div>
      <div className="thinking-effort-track" id="thinking-effort-steps" ref={trackRef}>
        <span
          className="thinking-effort-thumb"
          id="thinking-effort-marker"
          aria-hidden="true"
          ref={markerRef}
        ></span>
        {levels.map((lvl) => (
          // biome-ignore lint/a11y/useSemanticElements: button-based radio pattern for the thinking effort control
          <button
            key={lvl}
            type="button"
            className="thinking-effort-dot"
            data-level={lvl}
            role="radio"
            aria-checked={level === lvl}
            aria-label={lvl}
            title={lvl}
            onClick={() => void widgets.getState().setThinkingLevel(lvl)}
          ></button>
        ))}
      </div>
    </div>
  );
}

function WorkspaceBackupSection({ store }: { store: BackupStore }) {
  const backups = store((state) => state.backups);
  const queuedBackupId = store((state) => state.queuedBackupId);
  const unconfirmedRestoreId = store((state) => state.unconfirmedRestoreId);
  const backupAvailable = store((state) => state.available);
  const loading = store((state) => state.loading);
  const creating = store((state) => state.creating);
  const deletingId = store((state) => state.deletingId);
  const restoringId = store((state) => state.restoringId);
  const status = store((state) => state.status);
  const error = store((state) => state.error);
  const mutating = creating || deletingId !== null || restoringId !== null;
  const load = store((state) => state.load);
  const createBackup = store((state) => state.createBackup);
  const deleteBackup = store((state) => state.deleteBackup);
  const restoreBackup = store((state) => state.restoreBackup);
  const latestUsableBackup = backups.find(hasRestorableBackupMetadata);
  const visibleBackups = [
    ...backups
      .filter(hasRestorableBackupMetadata)
      .filter((backup, index) => index < 7 || backup.id === queuedBackupId || backup.id === unconfirmedRestoreId),
    ...backups.filter((backup) => !hasRestorableBackupMetadata(backup)),
  ];

  return (
    <div className="settings-section" id="workspace-backup-section">
      <h3 className="settings-section-title">{t("Workspace data backup")}</h3>
      <div className="settings-row">
        <span className="settings-label settings-label-stack">
          <span className="settings-label-main">{t("Back up this workspace")}</span>
          <span className="settings-label-sub">
            {t(
              "Snapshots notes, conversations, artifacts, tasks and automations into ~/.zicode/backups. Startup auto-backup runs at most once per day; the newest 7 are kept.",
            )}
          </span>
        </span>
        {backupAvailable ? (
          <button
            type="button"
            id="create-workspace-backup"
            className="ui-button ui-button--secondary settings-value-btn"
            disabled={mutating}
            onClick={() => void createBackup()}
          >
            {creating ? t("Backing up…") : t("Back up now")}
          </button>
        ) : (
          <span className="settings-help" role="note">
            {t("Workspace backups are available in the desktop app.")}
          </span>
        )}
      </div>
      <p
        className="settings-help"
        id="workspace-backup-status"
        role={error ? "alert" : "status"}
        aria-live={error ? "assertive" : "polite"}
        data-tone={error ? "error" : undefined}
      >
        {error ||
          status ||
          (latestUsableBackup
            ? `${t("Latest backup")}: ${new Date(latestUsableBackup.createdAt).toLocaleString()}`
            : backups.length > 0
              ? t("No usable backups; review damaged snapshots below")
              : t("No backups yet"))}
      </p>
      {error && queuedBackupId && (
        <p className="settings-help" role="status">
          {t("Restore queued. Restart ZiCode Studio to apply the backup.")}
        </p>
      )}
      {unconfirmedRestoreId && (
        <p className="settings-help" role="status">
          {t("Restore status is unknown. Refresh before trying again.")}
        </p>
      )}
      {backups.length > 0 ? (
        <ul className="workspace-backup-list" aria-label={t("Workspace backups")}>
          {visibleBackups.map((backup) => (
            <li key={backup.id} className="workspace-backup-item">
              <span className="workspace-backup-meta">
                <strong>
                  {backup.damaged ? `${t("Backup folder modified")}: ` : ""}
                  {new Date(backup.createdAt).toLocaleString()}
                </strong>
                {queuedBackupId === backup.id && <strong>{t("Queued for restore")}</strong>}
                <span>
                  {backup.damaged
                    ? backup.id
                    : `${formatBackupSize(backup.sizeBytes)} · ${backup.apps.join(", ")}`}
                </span>
                <span>
                  {backup.damaged
                    ? t("Backup metadata is damaged; restore unavailable")
                    : backup.formatVersion !== undefined && ![1, 2].includes(backup.formatVersion)
                    ? t("Unsupported backup format; restore unavailable")
                    : backup.formatVersion === 2 && !backup.contentSha256
                      ? t("Backup checksum missing; restore unavailable")
                      : backup.contentSha256 && !/^[a-f\d]{64}$/i.test(backup.contentSha256)
                        ? t("Backup checksum invalid; restore unavailable")
                      : backup.contentSha256
                        ? t("Content checksum stored; checked during restore")
                        : t("Legacy backup without content checksum")}
                </span>
              </span>
              <button
                type="button"
                className="ui-button ui-button--ghost ui-button--sm"
                disabled={mutating || queuedBackupId === backup.id || unconfirmedRestoreId === backup.id}
                onClick={async () => {
                  if (
                    (await globalThis.confirm?.(
                      `${t("Delete workspace backup")} “${backup.damaged ? backup.id : new Date(backup.createdAt).toLocaleString()}”? ${t("This cannot be undone.")}`,
                    )) !== true
                  ) {
                    return;
                  }
                  void deleteBackup(backup.id, backup.workspaceId);
                }}
              >
                {deletingId === backup.id ? t("Deleting…") : t("Delete")}
              </button>
              <button
                type="button"
                className="ui-button ui-button--secondary ui-button--sm"
                disabled={
                  mutating ||
                  queuedBackupId !== null ||
                  unconfirmedRestoreId !== null ||
                  !hasRestorableBackupMetadata(backup)
                }
                onClick={async () => {
                  if (
                    (await globalThis.confirm?.(
                      `${t("Restore workspace from backup")} “${new Date(
                        backup.createdAt,
                      ).toLocaleString()}”? ${t(
                        "Restore overwrites current workspace data; the current state is snapshotted first.",
                      )}`,
                    )) !== true
                  ) {
                    return;
                  }
                  void restoreBackup(backup.id, backup.workspaceId);
                }}
              >
                {restoringId === backup.id ? t("Restoring…") : t("Restore")}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <button
        type="button"
        className="ui-button ui-button--ghost ui-button--sm"
        onClick={() => void load()}
        disabled={loading}
      >
        {t("Refresh")}
      </button>
    </div>
  );
}

export function GeneralTab({
  store,
  widgets,
  controller,
}: {
  store: SettingsStore;
  widgets: SettingsWidgetsStore;
  controller: SettingsController;
}) {
  const toggles = widgets((state) => state.toggles);
  const thinkingLevel = widgets((state) => state.thinkingLevel);
  const toolsOnly = widgets((state) => state.toolsOnly);
  const taskNotifications = useTaskNotificationsState();
  const storagePersistence = useStoragePersistenceState();
  const [sessionExportState, setSessionExportState] = useState<"idle" | "busy" | "done" | "error">(
    "idle",
  );
  const [sessionImportState, setSessionImportState] = useState<"idle" | "busy" | "done" | "error">(
    "idle",
  );
  const [workMode, setWorkMode] = useState(() => {
    try {
      const saved = globalThis.localStorage?.getItem("picot-work-mode");
      return saved === "ask" || saved === "plan" ? saved : "craft";
    } catch {
      return "craft";
    }
  });
  const [sessionImportMessage, setSessionImportMessage] = useState("");
  const sessionImportInputRef = useRef<HTMLInputElement | null>(null);
  const sessionImportPending = useRef(false);
  const exportSessions = async () => {
    const workspaceId = controller.getWorkspaceId?.();
    if (!workspaceId) {
      setSessionExportState("error");
      return;
    }
    setSessionExportState("busy");
    try {
      const response = await fetch(
        `/v2/sessions/export?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      if (!response.ok) throw new Error(String(response.status));
      const payload = (await response.json()) as { backup?: unknown };
      const blob = new Blob([JSON.stringify(payload.backup ?? {}, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `zicode-sessions-${workspaceId.slice(0, 8)}.json`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
      setSessionExportState("done");
    } catch {
      setSessionExportState("error");
    }
  };
  const importSessions = async (file: File) => {
    if (sessionImportPending.current) return;
    const workspaceId = controller.getWorkspaceId?.();
    if (!workspaceId) {
      setSessionImportState("error");
      return;
    }
    const sceneId = controller.getSceneId?.();
    const input = sessionImportInputRef.current;
    const inImportView = () => {
      const { open, embedded, activeTab } = store.getState();
      return (open || embedded) && activeTab === "general";
    };
    let leftImportView = false;
    const unsubscribe = store.subscribe(() => {
      if (!inImportView()) leftImportView = true;
    });
    const isCurrent = () => !leftImportView && inImportView() && sessionImportInputRef.current === input &&
      controller.getWorkspaceId?.() === workspaceId && controller.getSceneId?.() === sceneId;
    sessionImportPending.current = true;
    setSessionImportState("busy");
    setSessionImportMessage("");
    try {
      if (file.size > 70 * 1024 * 1024) throw new Error("session_backup_too_large");
      const parsed = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error);
        reader.readAsText(file);
      });
      const payload = JSON.parse(parsed) as {
        schemaVersion?: unknown;
        sessions?: Array<{ sessionId?: unknown; projectPath?: unknown; content?: unknown }>;
      };
      if (payload.schemaVersion !== 1 || !Array.isArray(payload.sessions))
        throw new Error("session_backup_invalid");
      const sessions = payload.sessions.map((entry) => ({
        sessionId: typeof entry?.sessionId === "string" ? entry.sessionId : "",
        projectPath: typeof entry?.projectPath === "string" ? entry.projectPath : "",
        content: typeof entry?.content === "string" ? entry.content : "",
      }));
      const sourcePath = sessions[0]?.projectPath;
      if (
        !sourcePath ||
        sourcePath.length > 4096 ||
        sessions.some(
          (entry) => !entry.sessionId || !entry.content || entry.projectPath !== sourcePath,
        )
      )
        throw new Error("session_backup_invalid");
      if (
        !isCurrent() ||
        !(await window.confirm(
          t(
            "Import sessions from {path} into the current workspace? Session headers will use this workspace; historical message text and file paths stay unchanged.",
          ).replace("{path}", () => sourcePath),
        )) ||
        !isCurrent()
      ) {
        setSessionImportState("idle");
        return;
      }
      const response = await fetch("/v2/sessions/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, sessions, relinkSourcePath: sourcePath }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const result = (await response.json()) as {
        imported?: string[];
        skipped?: string[];
        errors?: string[];
      };
      setSessionImportMessage(
        t("Imported {imported}, skipped {skipped}, errors {errors}")
          .replace("{imported}", String(result.imported?.length ?? 0))
          .replace("{skipped}", String(result.skipped?.length ?? 0))
          .replace("{errors}", String(result.errors?.length ?? 0)),
      );
      setSessionImportState("done");
    } catch {
      setSessionImportState("error");
    } finally {
      unsubscribe();
      sessionImportPending.current = false;
    }
  };
  return (
    <div className="settings-body settings-general">
      <AppearancePreferences />
      <DesktopIntegrationSettings />
      <div className="settings-section" id="settings-auth-section" hidden>
        <div className="settings-section-title">{t("Protection")}</div>
        <div className="settings-row">
          <span className="settings-label">{t("Require login")}</span>
          <button
            type="button"
            className={`settings-toggle${toggles.auth ? " on" : ""}`}
            id="toggle-auth"
            role="switch"
            aria-checked={Boolean(toggles.auth)}
            aria-label={t("Require login")}
            onClick={() => widgets.getState().toggle("auth")}
          ></button>
        </div>
      </div>
      <section className="settings-section settings-general-group" aria-labelledby="settings-agent-title">
        <h2 className="settings-section-title" id="settings-agent-title">{t("Agent")}</h2>
        <div className="settings-row" id="setting-auto-compact">
          <span className="settings-label">{t("Auto-compaction")}</span>
          <SettingsToggle
            id="toggle-auto-compact"
            enabled={Boolean(toggles["auto-compact"])}
            ariaLabel={t("Auto-compaction")}
            onChange={() => widgets.getState().toggle("auto-compact")}
          />
        </div>
        <div className="settings-row" id="setting-thinking">
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Thinking effort")}</span>
            <span className="settings-label-sub">
              {toolsOnly ? t("Open or create an AI session in Chat to change thinking effort.") : t("Reasoning depth")}
            </span>
          </span>
          {!toolsOnly && <ThinkingEffortControl widgets={widgets} level={thinkingLevel} />}
        </div>
        <div className="settings-row" id="setting-work-mode">
          <span className="settings-label">{t("Default work mode")}</span>
          <Select
            id="setting-default-work-mode"
            value={workMode}
            label={t("Default work mode")}
            options={[
              { value: "ask", label: t("Ask") },
              { value: "craft", label: t("Craft") },
              { value: "plan", label: t("Plan") },
            ]}
            onChange={(value) => {
              setWorkMode(value);
              try {
                globalThis.localStorage?.setItem("picot-work-mode", value);
              } catch {
                // Persisting the preference is best-effort.
              }
              window.dispatchEvent(new CustomEvent("zicode:work-mode-changed"));
            }}
          />
        </div>
        <div className="settings-row">
          <span className="settings-label">{t("Show thinking")}</span>
          <SettingsToggle
            id="toggle-show-thinking"
            enabled={Boolean(toggles["show-thinking"])}
            ariaLabel={t("Show thinking")}
            onChange={() => widgets.getState().toggle("show-thinking")}
          />
        </div>
      </section>
      <section
        className={`settings-section settings-general-group${taskNotifications.hidden ? " hidden" : ""}`}
        id="mobile-task-notification-section"
        aria-labelledby="settings-mobile-title"
      >
        <h2 className="settings-section-title" id="settings-mobile-title">{t("Mobile")}</h2>
        <div className="settings-row">
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Task completion alerts")}</span>
            <span className="settings-label-sub">
              {t("Notify when Pi finishes in the background")}
            </span>
          </span>
          <button
            type="button"
            className={`settings-toggle${taskNotifications.enabled ? " on" : ""}`}
            id="toggle-mobile-task-notifications"
            role="switch"
            aria-checked={taskNotifications.enabled}
            disabled={
              taskNotifications.requesting ||
              !taskNotifications.supported ||
              taskNotifications.permission === "denied"
            }
            aria-busy={taskNotifications.requesting}
            aria-label={t("Task completion alerts")}
            onClick={() => void taskNotifications.setEnabled(!taskNotifications.enabled)}
          ></button>
        </div>
        <p
          className="settings-help"
          id="mobile-task-notification-status"
          role="status"
          aria-live="polite"
        >
          {t(taskNotifications.statusKey)}
        </p>
        <div
          className={`settings-row${storagePersistence.hidden ? " hidden" : ""}`}
          id="mobile-draft-storage-row"
        >
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Protect local drafts")}</span>
            <span className="settings-label-sub">
              {t("Ask the browser not to evict encrypted drafts automatically")}
            </span>
          </span>
          <button
            type="button"
            className="ui-button ui-button--secondary"
            id="protect-mobile-draft-storage"
            disabled={storagePersistence.buttonDisabled}
            aria-busy={storagePersistence.requesting}
            onClick={() => void storagePersistence.requestProtection()}
          >
            {t(storagePersistence.buttonKey)}
          </button>
        </div>
        <p
          className="settings-help"
          id="mobile-draft-storage-status"
          role="status"
          aria-live="polite"
        >
          {storagePersistence.statusText}
        </p>
      </section>
      <MemorySection memory={controller.memoryStore} />
      <TemplateSection />
      <details className="settings-section settings-general-group settings-general-disclosure" id="settings-data-section">
        <summary><h2 className="settings-section-title">{t("Data")}</h2></summary>
        <div className="settings-row">
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Export session backup")}</span>
            <span className="settings-label-sub">
              {t("Download every conversation in this workspace as readable JSON.")}
            </span>
          </span>
          <button
            type="button"
            id="export-sessions"
            className="ui-button ui-button--secondary settings-value-btn"
            disabled={sessionExportState === "busy"}
            onClick={() => void exportSessions()}
          >
            {sessionExportState === "busy" ? t("Exporting session backup…") : t("Export")}
          </button>
        </div>
        <p
          className="settings-help"
          id="session-export-status"
          role="status"
          aria-live="polite"
          data-tone={sessionExportState === "error" ? "error" : undefined}
        >
          {sessionExportState === "done"
            ? t("Session backup exported")
            : sessionExportState === "error"
              ? t("Export failed")
              : ""}
        </p>
        <div className="settings-row">
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Import session backup")}</span>
            <span className="settings-label-sub">
              {t("Restore conversations from a session backup file (existing sessions are kept).")}
            </span>
          </span>
          <input
            ref={sessionImportInputRef}
            id="import-sessions-input"
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importSessions(file);
            }}
          />
          <button
            type="button"
            id="import-sessions"
            className="ui-button ui-button--secondary settings-value-btn"
            disabled={sessionImportState === "busy"}
            onClick={() => sessionImportInputRef.current?.click()}
          >
            {sessionImportState === "busy" ? t("Importing session backup…") : t("Import")}
          </button>
        </div>
        <p
          className="settings-help"
          id="session-import-status"
          role="status"
          aria-live="polite"
          data-tone={sessionImportState === "error" ? "error" : undefined}
        >
          {sessionImportState === "done"
            ? sessionImportMessage
            : sessionImportState === "error"
              ? t("Import failed")
              : ""}
        </p>
        <WorkspaceBackupSection store={controller.backupStore} />
      </details>
    </div>
  );
}
