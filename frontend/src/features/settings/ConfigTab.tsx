import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { Select } from "../../shared/Select";
import { manualModelSuggestions, modelChannelPresets, type ModelChannelPresetId } from "../../../../contracts/model-channel-presets";
import type {
  ConfigModel,
  ConfigProvider,
  ConfigStore,
  ModelChoice,
  ProviderChannel,
} from "./configStore";
import { ModelProxySettings, modelProxyInvoke } from "./ModelProxySettings";

export function ConfigTab({ store }: { store: ConfigStore }) {
  const directoryKey = store(state => JSON.stringify([state.sceneName, state.routes?.directory?.revision]));
  const advanced = useRef<HTMLDetailsElement>(null);
  const configEditor = store((state) => state.configEditor);
  const modelsEditor = store((state) => state.modelsEditor);
  return (
    <div className="settings-body">
      <div className="settings-section">
        <div className="settings-section-title settings-section-title-row">
          <span>{t("Model channels")}</span>
          <button
            type="button"
            className="ui-button ui-button--secondary"
            id="provider-channel-add"
            onClick={() => void store.getState().openChannelEditor(null)}
          >
            {t("Add channel")}
          </button>
        </div>
        <p className="settings-help">
          {t("Choose a provider, enter its API key, then select a model. Keys stay in your system credential vault.")}
        </p>
        <ModelChannelPresets store={store} />
        <ChannelEditorForm store={store} openProxy={modelProxyInvoke() ? () => {
          if (!advanced.current) return;
          advanced.current.open = true;
          advanced.current.querySelector<HTMLInputElement>("#model-proxy-address")?.focus();
          advanced.current.querySelector("summary")?.scrollIntoView?.({ block: "center" });
        } : undefined} />
        <SharedModels key={directoryKey} store={store} />
        <div className="provider-channel-list" id="provider-channel-list">
          <ProviderChannelsPanel store={store} />
        </div>
      </div>
      <details className="settings-section model-disclosure">
        <summary>{t("Provider keys and model visibility")}</summary>
        <p className="settings-help">
          {t("Keys are stored in the operating system credential vault, separately from model configuration.")}
        </p>
        <div className="settings-api-keys" id="settings-api-keys">
          <ApiKeysPanel store={store} />
        </div>
      </details>
      <details ref={advanced} className="settings-section model-disclosure">
        <summary>{t("Proxy and advanced configuration")}</summary>
        <ModelProxySettings />
      <div className="settings-section">
        <div className="settings-section-title">{t("Agent")}</div>
        <div className="settings-config-meta">
          <span className="settings-label">{t("Agent config file")}</span>
          <span className="settings-static-value" id="inline-config-path" translate={configEditor.loading ? undefined : "no"}>
            {inlinePath(configEditor)}
          </span>
        </div>
        <InlineEditor store={store} kind="config" />
      </div>
      <div className="settings-section">
        <div className="settings-section-title">{t("Advanced provider JSON")}</div>
        <p className="settings-help">
          {t(
            "Edit {file} to add custom providers (Ollama, vLLM, LM Studio, OpenAI-compatible proxies, OpenRouter routing overrides, etc).",
          ).replace("{file}", "zicode/agent/models.json")}{" "}
          {t("See the")}{" "}
          <a
            href="https://github.com/earendil-works/pi-mono/blob/main/packages/coding-agent/docs/models.md"
            id="models-config-docs-link"
            onClick={(event) => {
              event.preventDefault();
              store.getState().openModelsDocs();
            }}
          >
            {t("models.json docs")}
          </a>{" "}
          {t("for the full schema. Changes are picked up immediately — no restart needed.")}
        </p>
        <div className="settings-config-meta">
          <span className="settings-label">{t("Providers file")}</span>
          <span className="settings-static-value" id="inline-models-path" translate={modelsEditor.loading ? undefined : "no"}>
            {inlinePath(modelsEditor)}
          </span>
        </div>
        <InlineEditor store={store} kind="models" />
      </div>
      </details>
    </div>
  );
}

const modelTypes = [
  ["text", "Text"], ["image", "Image generation"], ["multimodal", "Multimodal"], ["video", "Video"],
  ["embedding", "Embeddings"], ["audio", "Audio"], ["rerank", "Reranking"],
];
const modelKey = (m:ModelChoice) => JSON.stringify([m.provider,m.modelId]);

function SharedModels({ store }: { store:ConfigStore }) {
  const routes = store(state => state.routes);
  const scene = store(state => state.sceneName);
  const error = store(state => state.routeError);
  const saving = store(state => state.routeSaving);
  const [editing,setEditing] = useState("");
  const [alias,setAlias] = useState("");
  const [kind,setKind] = useState("text");
  const [primary,setPrimary] = useState(false);
  if (error) return <div role="alert">{error} <button className="ui-button" type="button" onClick={()=>void store.getState().loadRoutes()}>{t("Retry")}</button></div>;
  if (!routes) return null;
  const images = routes.blogImage?.models ?? [];
  const rows = routes.directory?.entries ?? [];
  const all = [...routes.models,...images];
  const textModels = routes.models.filter(m=>!m.kind || m.kind==="text" || m.kind==="multimodal");
  const key = (m:ModelChoice)=>modelKey(m);
  const display = (m:ModelChoice & {name?:string}) => (m.name || m.modelId)+" · "+m.provider+" / "+m.modelId;
  const chosen = all.find(m=>key(m)===editing);
  const image = images.some(m=>key(m)===editing);
  const duplicate = rows.some(m=>key(m)!==editing && m.alias.normalize("NFKC").toLowerCase()===alias.trim().normalize("NFKC").toLowerCase());
  function edit(value:string) {
    const row=rows.find(m=>key(m)===value);
    setEditing(value);
    setAlias(row?.alias ?? "");
    setKind(row?.kind ?? all.find(m=>key(m)===value)?.kind ?? "text");
    setPrimary(row?.primary ?? false);
  }
  return <fieldset className="studio-models" disabled={saving} aria-busy={saving}>
    <legend>{t("Shared models for {scene}").replace("{scene}",()=>t(scene))}</legend>
    <div className="studio-model-choice">
      <span className="settings-label">{t("Studio default")}</span>
      <Select id="studio-model-studio" label={t("Studio default")} value={routes.effective?key(routes.effective):""}
        options={[...(!routes.effective?[{value:"",label:t("Choose a default model")}]:[]),
          ...textModels.map(m=>({value:key(m),label:display(m)}))]}
        onChange={value=>{
          const m=textModels.find(x=>key(x)===value);
          if(m && !saving)void store.getState().selectModel("studio",{provider:m.provider,modelId:m.modelId});
        }}/>
    </div>
    {routes.directory && <>
      <p className="settings-help">{t("Apps choose an alias in their own settings. Renaming keeps existing selections.")}</p>
      {modelTypes.map(([id,label])=>{
        const matches=rows.filter(m=>m.kind===id);
        if(!matches.length)return null;
        return <section key={id}><strong>{t(label)}</strong>
          {matches.map(m=><div className="settings-config-actions" key={key(m)}>
            <button type="button" className="ui-button" onClick={()=>edit(key(m))}>{m.alias}{m.primary?" ★":""}</button>
            <span className="settings-help">{m.provider} / {m.modelId} {!all.some(x=>key(x)===key(m))&&t("Unavailable")}</span>
            <button type="button" className="ui-button" onClick={()=>void store.getState().saveAliases(rows.filter(x=>key(x)!==key(m)))}>{t("Remove alias")}</button>
          </div>)}
        </section>;
      })}
      <div className="studio-model-choice">
        <span className="settings-label">{t("Model alias")}</span>
        <Select id="studio-alias-model" label={t("Model alias")} value={editing}
          options={[{value:"",label:t("Select a model to name")},...all.map(m=>({value:key(m),label:display(m)}))]} onChange={edit}/>
      </div>
      {chosen && <>
        <div className="studio-model-choice">
          <input className="ui-input" placeholder={t("Model alias")} aria-label={t("Model alias")} maxLength={64}
            value={alias} onChange={e=>setAlias(e.currentTarget.value)}/>
          <Select id="studio-alias-type" label={t("Model type")} value={kind}
            options={modelTypes.filter(([id])=>image?id==="image":id!=="image").map(([value,label])=>({value,label:t(label)}))}
            onChange={value=>{setKind(value);setPrimary(false);}}/>
        </div>
        {duplicate&&<span role="alert">{t("Choose a unique alias")}</span>}
        <div className="settings-config-actions">
          <label><input type="checkbox" checked={primary} onChange={e=>setPrimary(e.currentTarget.checked)}/>{t("Default for this type")}</label>
          <button className="ui-button" type="button" disabled={!alias.trim()||duplicate} onClick={()=>{
            const next=rows.filter(m=>key(m)!==editing).map(m=>primary&&m.kind===kind?{...m,primary:false}:m);
            next.push({provider:chosen.provider,modelId:chosen.modelId,alias:alias.trim(),kind,primary});
            void store.getState().saveAliases(next);
          }}>{t("Save alias")}</button>
        </div>
      </>}
    </>}
    {routes.blogImage&&<div className="settings-config-actions">
      <button type="button" className="ui-button" onClick={()=>void store.getState().refreshImageModels()}>{t("Refresh OpenAI image models")}</button>
      {!images.length && <span className="settings-help">{t("No image models found. Save the OpenAI channel and refresh.")}</span>}
    </div>}
  </fieldset>;
}

function inlinePath(editor: { path: string; loading: boolean }): string {
  if (editor.loading) return t("Loading…");
  return editor.path;
}

function ApiKeysPanel({ store }: { store: ConfigStore }) {
  const status = store((state) => state.apiStatus);
  const error = store((state) => state.apiError);
  const providers = store((state) => state.providers);
  const search = store((state) => state.apiSearch);
  const revealAll = store((state) => state.revealAll);
  const setSearch = store((state) => state.setApiSearch);
  const setRevealAll = store((state) => state.setRevealAll);

  if (status === "loading") {
    return <div className="settings-api-keys-loading">{t("Loading providers…")}</div>;
  }
  if (status === "error") {
    return (
      <div className="settings-api-keys-empty">
        <div>{error || t("Failed to load providers.")}</div>
        <button
          type="button"
          className="ui-button ui-button--secondary config-editor-cancel"
          style={{ marginTop: "var(--space-2)" }}
          onClick={() => void store.getState().loadApiKeys()}
        >
          {t("Retry")}
        </button>
      </div>
    );
  }
  if (providers.length === 0) {
    return <div className="settings-api-keys-empty">{t("No providers known.")}</div>;
  }

  const query = search.trim().toLocaleLowerCase();
  const visibleProviders = providers
    .filter((provider) => query
      ? `${provider.displayName || ""} ${provider.provider}`.toLocaleLowerCase().includes(query)
      : revealAll || provider.configured)
    .sort((a, b) => Number(b.configured) - Number(a.configured));

  return (
    <>
      <div className="settings-provider-filter">
        <input
          type="search"
          id="provider-auth-search"
          className="ui-input"
          enterKeyHint="search"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={t("Search providers…")}
          aria-label={t("Search providers")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button
          type="button"
          id="provider-auth-show-all"
          className="ui-button ui-button--secondary"
          onClick={() => setRevealAll(!revealAll)}
        >
          {revealAll ? t("Show configured only") : t("Show all providers")}
        </button>
      </div>
      {visibleProviders.length === 0 ? (
        <div className="settings-api-keys-empty">
          {query ? t("No matches") : t("No configured providers. Search or show all providers to add a key.")}
        </div>
      ) : null}
      {visibleProviders.map((provider) => (
        <ApiKeyRow key={provider.provider} store={store} provider={provider} />
      ))}
    </>
  );
}

function ApiKeyRow({ store, provider }: { store: ConfigStore; provider: ConfigProvider }) {
  const editingProvider = store((state) => state.editingProvider);
  const expanded = store((state) => state.expandedProviders[provider.provider] ?? true);
  const toggleExpanded = store((state) => state.toggleProviderExpanded);
  const models = Array.isArray(provider.models) ? provider.models : [];
  const hasConfiguredModels = provider.configured && models.length > 0;
  const editing = editingProvider?.provider === provider.provider;

  if (editing) return <ApiKeyEditor store={store} provider={provider} />;

  return (
    <div className="api-key-row" data-provider={provider.provider}>
      <div className="api-key-row-header">
        <button
          type="button"
          className="api-provider-toggle"
          aria-label={`Toggle ${provider.displayName || provider.provider} models`}
          aria-expanded={hasConfiguredModels ? expanded : false}
          style={hasConfiguredModels ? undefined : { visibility: "hidden" }}
          onClick={() => hasConfiguredModels && toggleExpanded(provider.provider)}
        >
          ▼
        </button>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: ARIA button pattern preserved from the vanilla API key row */}
        {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is applied conditionally when models exist */}
        <div
          className="api-key-row-info"
          role={hasConfiguredModels ? "button" : undefined}
          tabIndex={hasConfiguredModels ? 0 : undefined}
          aria-label={hasConfiguredModels ? `Toggle ${provider.displayName || provider.provider} models` : undefined}
          onClick={(event) => {
            if (hasConfiguredModels && !(event.target as HTMLElement).closest?.(".api-key-row-actions")) {
              toggleExpanded(provider.provider);
            }
          }}
          onKeyDown={(event) => {
            if (hasConfiguredModels && (event.key === "Enter" || event.key === " ")) {
              event.preventDefault();
              toggleExpanded(provider.provider);
            }
          }}
        >
          <div className="api-key-row-name" translate="no">{provider.displayName || provider.provider}</div>
        </div>
        {hasConfiguredModels ? (
          <div className="api-key-row-summary">{describeProviderSummary(models)}</div>
        ) : null}
        <div className="api-key-row-actions">
          {hasConfiguredModels ? (
            <button
              type="button"
              className="api-model-check-visible"
              disabled={!models.some((model) => model.available)}
              onClick={() => void store.getState().checkModelHealth(provider.provider)}
            >
              {t("Check health")}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void store.getState().openApiKeyEditor(provider)}
          >
            {provider.configured ? t("Update") : t("Set key")}
          </button>
          {provider.configured && provider.source === "stored" ? (
            <button
              type="button"
              className="danger"
              onClick={() => void store.getState().removeApiKey(provider)}
            >
              {t("Remove")}
            </button>
          ) : null}
        </div>
      </div>
      {hasConfiguredModels ? (
        <ModelList store={store} provider={provider} models={models} expanded={expanded} />
      ) : null}
    </div>
  );
}

function ApiKeyEditor({ store, provider }: { store: ConfigStore; provider: ConfigProvider }) {
  const input = store((state) => state.apiKeyInput);
  const error = store((state) => state.apiKeyError);
  const saving = store((state) => state.apiKeySaving);
  const keyPrefix = store((state) => state.keyPrefix);
  const setInput = store((state) => state.setApiKeyInput);
  const close = store((state) => state.closeApiKeyEditor);
  const save = store((state) => state.saveApiKey);
  return (
    <form
      className="api-key-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="api-key-row-name">
        <span translate="no">{provider.displayName || provider.provider}</span>{" "}{t("API key")}
      </div>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("Paste API key…")}
        aria-label={t("API key")}
        value={input}
        onChange={(event) => setInput(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        }}
      />
      {keyPrefix ? (
        <span className="api-key-prefix-hint">
          {t("API key is configured (prefix {prefix})").replace("{prefix}", keyPrefix)}
        </span>
      ) : null}
      <div
        className="api-key-editor-error"
        style={{ display: error ? undefined : "none" }}
      >
        {error}
      </div>
      <div className="api-key-editor-actions">
        <button type="button" className="ui-button ui-button--secondary config-editor-cancel" onClick={close}>
          {t("Cancel")}
        </button>
        <button
          type="submit"
          className="ui-button ui-button--primary"
          disabled={saving}
        >
          {t("Save")}
        </button>
      </div>
    </form>
  );
}

function ModelList({
  store,
  provider,
  models,
  expanded,
}: {
  store: ConfigStore;
  provider: ConfigProvider;
  models: ConfigModel[];
  expanded: boolean;
}) {
  const visibilitySaving = store((state) => state.visibilitySaving);
  const allEnabled = models.every((model) => model.visible !== false);
  return (
    <div className={`api-model-list${expanded ? "" : " collapsed"}`}>
      <div className="api-model-list-heading">
        <span></span>
        <span>{t("Model")}</span>
        <div className="api-model-list-heading-actions"></div>
        <label className="api-model-select-all">
          <input
            type="checkbox"
            className="api-model-select-all-toggle"
            checked={allEnabled}
            disabled={visibilitySaving}
            aria-label={`${allEnabled ? "Deselect" : "Select"} all ${provider.displayName || provider.provider} models`}
            onChange={(event) =>
              void store.getState().setAllModelsVisibility(provider.provider, event.target.checked)
            }
          />
        </label>
      </div>
      {models.map((model) => (
        <ModelRow key={model.id} store={store} provider={provider.provider} model={model} />
      ))}
    </div>
  );
}

function ModelRow({
  store,
  provider,
  model,
}: {
  store: ConfigStore;
  provider: string;
  model: ConfigModel;
}) {
  const checkingModels = store((state) => state.checkingModels);
  const visibilitySaving = store((state) => state.visibilitySaving);
  const checking = checkingModels.includes(`${provider}::${model.id}`);
  const health = checking
    ? { status: "checking" as const }
    : model.health || { status: "unknown" as const };
  const statusText = checking
    ? t("Checking health...")
    : describeModelStatus(model);
  return (
    <div
      className="api-model-row"
      data-provider={provider}
      data-model-id={model.id}
      data-available={String(model.available)}
    >
      <span
        className={`api-model-health-dot ${health.status || "unknown"}`}
        title={checking ? t("Checking health") : describeModelHealth(health as { status?: string; latencyMs?: number; error?: string })}
      ></span>
      <div className="api-model-label">
        <div className="api-model-name" translate="no">{model.name || model.id}</div>
        <div className="api-model-health-status">{statusText}</div>
      </div>
      <div className="api-model-actions">
        <label className="api-model-visibility">
          <input
            type="checkbox"
            className="api-model-visibility-toggle"
            aria-label={`Enable ${model.name || model.id}`}
            checked={model.visible !== false}
            disabled={visibilitySaving}
            onChange={(event) =>
              void store
                .getState()
                .setModelVisibility(provider, model.id, event.target.checked)
            }
          />
        </label>
      </div>
    </div>
  );
}

function ProviderChannelsPanel({ store }: { store: ConfigStore }) {
  const status = store((state) => state.channelStatus);
  const channels = store((state) => state.channels);
  const error = store((state) => state.channelError);
  if (status === "loading") {
    return <div>{t("Loading channels…")}</div>;
  }
  if (status === "error" && error) {
    return (
      <div className="settings-api-keys-empty" role="alert">
        {error}
        <button type="button" className="ui-button" onClick={() => void store.getState().loadAll()}>{t("Retry")}</button>
      </div>
    );
  }
  if (channels.length === 0) {
    return error ? <p role="alert">{error}</p> : null;
  }
  return (
    <>
      {error ? <p role="alert">{error}</p> : null}
      {channels.map((channel) => (
        <ChannelRow key={channel.provider} store={store} channel={channel} />
      ))}
    </>
  );
}

function ChannelRow({ store, channel }: { store: ConfigStore; channel: ProviderChannel }) {
  const syncing = store((state) => state.syncingChannel);
  const testing = store((state) => state.testingChannel);
  const toggling = store((state) => state.togglingChannel);
  const editorOpen = store((state) => state.channelEditor !== null);
  const saving = store((state) => state.channelSaving);
  const check = store((state) => state.channelCheck);
  return (
    <div className="provider-channel-row">
      <div>
        <strong translate="no">{channel.displayName || channel.provider}</strong>
        {channel.enabled === false ? (
          <span className="ui-badge" title={t("Enable this channel before making requests.")}>
            {t("Disabled")}
          </span>
        ) : null}
        <span translate="no">
          {channel.displayName ? `${channel.provider} · ` : ""}{channel.api} · {channel.baseUrl}
        </span>
      </div>
      <div>
        <button
          type="button"
          className="ui-button ui-button--secondary"
          disabled={!channel.revision || editorOpen || saving || Boolean(testing) || Boolean(syncing) || Boolean(toggling)}
          aria-busy={toggling === channel.provider}
          onClick={() => void store.getState().setChannelEnabled(channel, channel.enabled === false)}
        >
          {toggling === channel.provider
            ? t(channel.enabled === false ? "Enabling channel…" : "Disabling channel…")
            : t(channel.enabled === false ? "Enable channel" : "Disable channel")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--secondary"
          disabled={Boolean(toggling)}
          onClick={() => void store.getState().openChannelEditor(channel)}
        >
          {t("Edit")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--secondary"
          disabled={Boolean(toggling)}
          onClick={() => store.getState().duplicateChannel(channel)}
        >
          {t("Copy channel")}
        </button>
        <button
          type="button"
          className="ui-button ui-button--secondary"
          disabled={channel.enabled === false || Boolean(testing) || Boolean(syncing) || Boolean(toggling)}
          aria-busy={testing === channel.provider}
          title={t("A connection check may make one short model request and incur provider charges.")}
          onClick={() => void store.getState().testChannelConnection(channel)}
        >
          {testing === channel.provider ? t("Checking connection…") : t("Test connection")}
        </button>
        {channel.catalogSync ? (
          <button
            type="button"
            className="ui-button ui-button--secondary"
            disabled={channel.enabled === false || (channel.authHeader !== false && channel.configured !== true) || Boolean(syncing) || Boolean(toggling)}
            aria-busy={syncing === channel.provider}
            onClick={() => void store.getState().syncChannel(channel)}
          >
            {t(channel.catalogSync === "openai" ? "Discover models" : "Refresh models")}
          </button>
        ) : null}
        <button
          type="button"
          className="ui-button ui-button--secondary danger"
          disabled={Boolean(toggling)}
          onClick={() => void store.getState().removeChannel(channel)}
        >
          {t("Remove")}
        </button>
      </div>
      {check && check.provider === channel.provider ? (
        <p role="status" aria-live="polite" data-tone={check.ok ? "ok" : "error"}>{check.message}</p>
      ) : null}
    </div>
  );
}

function ModelChannelPresets({ store }: { store: ConfigStore }) {
  const status = store((state) => state.channelStatus);
  const saving = store((state) => state.channelSaving);
  const open = store((state) => state.openChannelPreset);
  const selected = store((state) => state.channelEditor?.preset);
  return (
    <fieldset className="settings-config-actions provider-channel-presets" aria-label={t("Model channel presets")}>
      {(Object.keys(modelChannelPresets) as ModelChannelPresetId[]).map((id) => (
        <button
          key={id}
          type="button"
          className="ui-button ui-button--secondary"
          aria-label={t("Set up {provider}").replace("{provider}", modelChannelPresets[id].displayName)}
          aria-expanded={selected === id}
          disabled={status !== "ready" || saving}
          onClick={() => open(id)}
        >
          {modelChannelPresets[id].displayName}
        </button>
      ))}
    </fieldset>
  );
}

function ChannelEditorForm({ store, openProxy }: { store: ConfigStore; openProxy?: () => void }) {
  const form = store((state) => state.channelEditor);
  const saving = store((state) => state.channelSaving);
  const error = store((state) => state.channelEditorError);
  const notice = store((state) => state.channelEditorNotice);
  const setForm = store((state) => state.setChannelForm);
  const close = store((state) => state.closeChannelEditor);
  const save = store((state) => state.saveChannel);
  const modelInput = useRef<HTMLInputElement>(null);
  const manual = form?.catalogFallback === "manual";
  useEffect(() => {
    if (manual) modelInput.current?.focus();
  }, [manual]);
  if (!form) return null;
  if (form.preset) {
    const suggestions = manualModelSuggestions(form.preset);
    return (
      <form
        className="provider-channel-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="provider-channel-wide">
          <span>{form.displayName} · {t("API key")}</span>
          <input
            className="ui-input"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            required
            disabled={saving}
            value={form.apiKey}
            onChange={(event) => setForm({ apiKey: event.target.value })}
          />
        </label>
        {(suggestions || manual) && (
          <label className="provider-channel-wide">
            <span>{suggestions ? t("Choose or enter a model ID") : t("Enter a model ID")}</span>
            <input
              className="ui-input"
              list={suggestions ? "preset-model-suggestions" : undefined}
              ref={modelInput}
              required
              maxLength={256}
              disabled={saving}
              value={form.modelsText}
              onChange={(event) => setForm({ modelsText: event.target.value })}
            />
            {suggestions ? <>
              <datalist id="preset-model-suggestions">
                {suggestions.map((id) => <option key={id} value={id} />)}
              </datalist>
              <span>{t("Examples only. Saving does not verify the key or model access.")} {suggestions.join(" · ")}</span>
            </> : <span>{t("Saving manually does not verify the key or model access.")}</span>}
          </label>
        )}
        <div className="settings-save-status provider-channel-wide" role="status" data-tone={error ? "error" : undefined}>
          {error}
        </div>
        <div className="settings-config-actions provider-channel-wide">
          <button type="button" className="ui-button ui-button--secondary" disabled={saving} onClick={close}>
            {t("Cancel")}
          </button>
          {error && form.catalogNetworkError && openProxy &&
            <button type="button" className="ui-button ui-button--secondary" disabled={saving} onClick={openProxy}>
              {t("Check model proxy")}
            </button>}
          {form.catalogFallback && <button type="button" className="ui-button ui-button--secondary" disabled={saving}
            onClick={() => setForm({ catalogFallback: manual ? "available" : "manual" })}>
            {manual ? t("Back to catalog") : t("Enter model ID manually")}
          </button>}
          <button type="submit" className="ui-button ui-button--primary" disabled={saving}>
            {suggestions || manual ? t(saving ? "Saving…" : "Save") : t(saving ? "Loading models…" : "Save and load models")}
          </button>
        </div>
      </form>
    );
  }
  return (
    <form
      className="provider-channel-editor"
      id="provider-channel-editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <input id="provider-channel-original-id" type="hidden" value={form.originalProvider} />
      <label>
        <span>{t("Channel ID")}</span>
        <input
          className="ui-input"
          id="provider-channel-id"
          required
          pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,63}"
          placeholder="team-proxy"
          value={form.provider}
          onChange={(event) => setForm({ provider: event.target.value })}
        />
      </label>
      <label>
        <span>{t("Display name")}</span>
        <input
          className="ui-input"
          id="provider-channel-display-name"
          maxLength={100}
          placeholder={t("Optional channel name")}
          value={form.displayName}
          onChange={(event) => setForm({ displayName: event.target.value })}
        />
      </label>
      <label className="provider-channel-wide">
        <span>{t("Base URL")}</span>
        <input
          className="ui-input"
          id="provider-channel-base-url"
          required
          type="url"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://models.example.com/v1"
          value={form.baseUrl}
          onChange={(event) => setForm({ baseUrl: event.target.value })}
        />
      </label>
      <div className="config-field">
        <span>{t("API protocol")}</span>
        <Select
          id="provider-channel-api"
          value={form.api}
          label={t("API protocol")}
          options={[
            { value: "openai-completions", label: "OpenAI Chat Completions" },
            { value: "openai-responses", label: "OpenAI Responses" },
            { value: "anthropic-messages", label: "Anthropic Messages" },
            { value: "google-generative-ai", label: "Google Generative AI" },
          ]}
          onChange={(value) => setForm({ api: value })}
        />
      </div>
      <label>
        <span>{t("API key")}</span>
        <input
          className="ui-input"
          id="provider-channel-api-key"
          type="password"
          disabled={!form.authHeader}
          autoComplete="new-password"
          placeholder={t(form.originalProvider ? "Leave blank to keep current key" : "Enter a key for this channel if required")}
          value={form.apiKey}
          onChange={(event) => setForm({ apiKey: event.target.value })}
        />
        {form.keyPrefix ? (
          <span className="api-key-prefix-hint">
            {t("API key is configured (prefix {prefix})").replace("{prefix}", form.keyPrefix)}
          </span>
        ) : null}
      </label>
      <label className="provider-channel-wide">
        <input
          type="checkbox"
          checked={form.authHeader}
          onChange={(event) =>
            setForm({ authHeader: event.target.checked, ...(event.target.checked ? {} : { apiKey: "" }) })
          }
        />
        <span>{t("Send API key as a bearer token")}</span>
        <span>{t("Disable only for a model service that does not require authentication.")}</span>
      </label>
      <label className="provider-channel-wide">
        <span>{t("Models (one ID per line)")}</span>
        <textarea
          className="ui-textarea"
          id="provider-channel-models"
          required={!(["openai-completions", "openai-responses"].includes(form.api))}
          rows={4}
          placeholder={"gpt-5.2\ngpt-5.2-codex"}
          value={form.modelsText}
          onChange={(event) => setForm({ modelsText: event.target.value })}
        ></textarea>
      </label>
      <details className="provider-channel-wide">
        <summary>{t("Model details JSON")}</summary>
        <p className="settings-help">{t("Optional model name, contextWindow, maxTokens, and cost per million tokens. IDs must match the list above.")}</p>
        <textarea
          className="ui-textarea"
          id="provider-channel-model-details"
          rows={8}
          spellCheck={false}
          value={form.modelDetailsJson}
          onChange={(event) => setForm({ modelDetailsJson: event.target.value })}
        ></textarea>
      </details>
      <div
        className="settings-save-status provider-channel-wide"
        id="provider-channel-status"
        aria-live="polite"
        role="status"
        data-tone={error ? "error" : undefined}
      >
        {error || notice || ""}
      </div>
      <div className="settings-config-actions provider-channel-wide">
        <button
          type="button"
          className="ui-button ui-button--secondary"
          id="provider-channel-cancel"
          onClick={close}
        >
          {t("Cancel")}
        </button>
        <button
          type="submit"
          className="ui-button ui-button--primary"
          id="provider-channel-save"
          disabled={saving}
        >
          {saving ? t("Saving…") : t("Save channel")}
        </button>
      </div>
    </form>
  );
}

function InlineEditor({
  store,
  kind,
}: {
  store: ConfigStore;
  kind: "config" | "models";
}) {
  const editor = store((state) => (kind === "config" ? state.configEditor : state.modelsEditor));
  const savingDefault = store((state) => kind === "config" && state.routeSaving);
  const textareaId = kind === "config" ? "inline-config-textarea" : "inline-models-textarea";
  const errorId = kind === "config" ? "inline-config-error" : "inline-models-error";
  const saveId = kind === "config" ? "inline-config-save" : "inline-models-save";
  const insertExample = store((state) => state.insertModelsExample);
  const saveAction = store((state) =>
    kind === "config" ? state.saveConfigEditor : state.saveModelsEditor,
  );
  return (
    <>
      <textarea
        className="ui-textarea config-editor-textarea settings-config-textarea"
        id={textareaId}
        readOnly={editor.loading || editor.saving || savingDefault}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        placeholder={kind === "models" ? '{ "providers": { ... } }' : undefined}
        aria-label={
          kind === "config" ? t("Agent config file") : t("Providers file")
        }
        value={editor.content}
        onChange={(event) =>
          store.setState({
            ...(kind === "config"
              ? { configEditor: { ...editor, content: event.target.value, message: null } }
              : { modelsEditor: { ...editor, content: event.target.value, message: null } }),
          })
        }
      ></textarea>
      <div className="settings-config-actions">
        <div
          className={`config-editor-error settings-save-status${editor.message ? "" : " hidden"}`}
          id={errorId}
          aria-live="polite"
          role="status"
          data-tone={editor.message?.tone}
        >
          {editor.message?.message || ""}
        </div>
        <div className="settings-config-button-group">
          {kind === "models" ? (
            <button
              type="button"
              className="ui-button ui-button--secondary"
              id="inline-models-insert-example"
              onClick={() => insertExample()}
            >
              {t("Insert example")}
            </button>
          ) : null}
          <button
            type="button"
            className="ui-button ui-button--primary"
            id={saveId}
            disabled={editor.saving}
            onClick={() => void saveAction()}
          >
            {editor.saving ? t("Saving…") : t("Save")}
          </button>
        </div>
      </div>
    </>
  );
}

function describeProviderSummary(models: ConfigModel[]): string {
  // The summary reflects the usable set: models the user can pick. Hidden
  // catalog aliases (auto-hidden when the gateway rejects them) still show
  // their own per-row health, but no longer inflate the summary's issue count.
  const visible = models.filter((model) => model.visible !== false);
  const enabled = visible.length;
  const healthy = visible.filter((model) => model.health?.status === "healthy").length;
  const issues = visible.filter((model) => model.health?.status === "unhealthy").length;
  return `${enabled} ${t("enabled")} · ${healthy} ${t("healthy")} · ${issues} ${t("issues")}`;
}

function describeModelStatus(model: ConfigModel): string {
  const parts: string[] = [];
  if (!model.available) parts.push(t("No key available"));
  parts.push(describeModelHealth(model.health || { status: "unknown" }));
  return parts.join(" · ");
}

function describeModelHealth(health: {
  status?: string;
  latencyMs?: number;
  error?: string;
}): string {
  if (!health || health.status === "unknown")
    return health?.error ? `${t("Health unknown")}: ${t(health.error)}` : t("Health unknown");
  if (health.status === "healthy") {
    return health.latencyMs ? `${t("Healthy")} (${health.latencyMs}ms)` : t("Healthy");
  }
  return health.error ? `${t("Failed")}: ${t(health.error)}` : t("Failed");
}
