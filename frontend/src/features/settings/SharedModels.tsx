import { useState } from "react";
import { t } from "../../shared/i18n";
import { Select } from "../../shared/Select";
import type { ConfigStore, ModelChoice } from "./configStore";

const modelTypes = [
  ["text", "Text"],
  ["image", "Image generation"],
  ["multimodal", "Multimodal"],
  ["video", "Video"],
  ["embedding", "Embeddings"],
  ["audio", "Audio"],
  ["rerank", "Reranking"],
];
const modelKey = ({ provider, modelId }: ModelChoice) => JSON.stringify([provider, modelId]);

export function SharedModels({ store }: { store: ConfigStore }) {
  const routes = store((state) => state.routes);
  const scene = store((state) => state.sceneName);
  const error = store((state) => state.routeError);
  const saving = store((state) => state.routeSaving);
  const [editing, setEditing] = useState("");
  const [alias, setAlias] = useState("");
  const [kind, setKind] = useState("text");
  const [primary, setPrimary] = useState(false);
  if (error)
    return (
      <div role="alert">
        {error}{" "}
        <button
          className="ui-button"
          type="button"
          onClick={() => void store.getState().loadRoutes()}
        >
          {t("Retry")}
        </button>
      </div>
    );
  if (!routes) return null;
  const images = routes.blogImage?.models ?? [];
  const rows = routes.directory?.entries ?? [];
  const all = [...routes.models, ...images];
  const textModels = routes.models.filter(
    (m) => !m.kind || m.kind === "text" || m.kind === "multimodal",
  );
  const display = (m: ModelChoice & { name?: string }) =>
    (m.name || m.modelId) + " · " + m.provider + " / " + m.modelId;
  const chosen = all.find((m) => modelKey(m) === editing);
  const image = images.some((m) => modelKey(m) === editing);
  const duplicate = rows.some(
    (m) =>
      modelKey(m) !== editing &&
      m.alias.normalize("NFKC").toLowerCase() === alias.trim().normalize("NFKC").toLowerCase(),
  );
  function edit(value: string) {
    const row = rows.find((m) => modelKey(m) === value);
    setEditing(value);
    setAlias(row?.alias ?? "");
    setKind(row?.kind ?? all.find((m) => modelKey(m) === value)?.kind ?? "text");
    setPrimary(row?.primary ?? false);
  }
  return (
    <fieldset className="studio-models" disabled={saving} aria-busy={saving}>
      <legend>{t("Shared models for {scene}").replace("{scene}", () => t(scene))}</legend>
      <div className="studio-model-choice">
        <span className="settings-label">{t("Studio default")}</span>
        <Select
          id="studio-model-studio"
          label={t("Studio default")}
          value={routes.effective ? modelKey(routes.effective) : ""}
          options={[
            ...(!routes.effective ? [{ value: "", label: t("Choose a default model") }] : []),
            ...textModels.map((m) => ({ value: modelKey(m), label: display(m) })),
          ]}
          onChange={(value) => {
            const m = textModels.find((x) => modelKey(x) === value);
            if (m && !saving)
              void store
                .getState()
                .selectModel("studio", { provider: m.provider, modelId: m.modelId });
          }}
        />
      </div>
      {routes.directory && (
        <>
          <p className="settings-help">
            {t("Apps choose an alias in their own settings. Renaming keeps existing selections.")}
          </p>
          {modelTypes.map(([id, label]) => {
            const matches = rows.filter((row) => row.kind === id);
            if (!matches.length) return null;
            return (
              <section key={id} className="studio-alias-group">
                <strong>{t(label)}</strong>
                {matches.map((row) => {
                  const rowKey = modelKey(row);
                  const name = row.alias + (row.primary ? " ★" : "");
                  return (
                    <fieldset key={rowKey} className="studio-alias-row" aria-label={name}>
                      <button
                        type="button"
                        className="ui-button studio-alias-edit"
                        onClick={() => edit(rowKey)}
                      >
                        {name}
                      </button>
                      <span className="studio-alias-source">
                        {row.provider} / {row.modelId}{" "}
                        {!all.some((model) => modelKey(model) === rowKey) && t("Unavailable")}
                      </span>
                      <button
                        type="button"
                        className="ui-button ui-button--ghost studio-alias-remove"
                        aria-label={t("Remove alias") + " " + row.alias}
                        onClick={() =>
                          void store
                            .getState()
                            .saveAliases(rows.filter((item) => modelKey(item) !== rowKey))
                        }
                      >
                        {t("Remove alias")}
                      </button>
                    </fieldset>
                  );
                })}
              </section>
            );
          })}
          <div className="studio-model-choice">
            <span className="settings-label">{t("Model alias")}</span>
            <Select
              id="studio-alias-model"
              label={t("Model alias")}
              value={editing}
              options={[
                { value: "", label: t("Select a model to name") },
                ...all.map((m) => ({ value: modelKey(m), label: display(m) })),
              ]}
              onChange={edit}
            />
          </div>
          {chosen && (
            <>
              <div className="studio-model-choice">
                <input
                  className="ui-input"
                  placeholder={t("Model alias")}
                  aria-label={t("Model alias")}
                  maxLength={64}
                  value={alias}
                  onChange={(e) => setAlias(e.currentTarget.value)}
                />
                <Select
                  id="studio-alias-type"
                  label={t("Model type")}
                  value={kind}
                  options={modelTypes
                    .filter(([id]) => (image ? id === "image" : id !== "image"))
                    .map(([value, label]) => ({ value, label: t(label) }))}
                  onChange={(value) => {
                    setKind(value);
                    setPrimary(false);
                  }}
                />
              </div>
              {duplicate && <span role="alert">{t("Choose a unique alias")}</span>}
              <div className="settings-config-actions">
                <label>
                  <input
                    type="checkbox"
                    checked={primary}
                    onChange={(e) => setPrimary(e.currentTarget.checked)}
                  />
                  {t("Default for this type")}
                </label>
                <button
                  className="ui-button"
                  type="button"
                  disabled={!alias.trim() || duplicate}
                  onClick={() => {
                    const next = rows
                      .filter((m) => modelKey(m) !== editing)
                      .map((m) => (primary && m.kind === kind ? { ...m, primary: false } : m));
                    next.push({
                      provider: chosen.provider,
                      modelId: chosen.modelId,
                      alias: alias.trim(),
                      kind,
                      primary,
                    });
                    void store.getState().saveAliases(next);
                  }}
                >
                  {t("Save alias")}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {routes.blogImage && (
        <div className="settings-config-actions">
          <button
            type="button"
            className="ui-button"
            onClick={() => void store.getState().refreshImageModels()}
          >
            {t("Refresh OpenAI image models")}
          </button>
          {!images.length && (
            <span className="settings-help">
              {t("No image models found. Save the OpenAI channel and refresh.")}
            </span>
          )}
        </div>
      )}
    </fieldset>
  );
}
