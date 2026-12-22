import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";
import { AnimationInstall, type AnimationInstallActions } from "./AnimationInstall";
import { AnimationPlayback } from "./AnimationPlayback";

import {
  rasterizeCaption,
  type AnimationCaption,
  type CaptionPosition,
  type CaptionSize,
} from "./animation-caption";

export interface AnimationAsset {
  id: number;
  name: string;
}

export type SavedAtlasSource = { libraryId: string; assetId: number };

type AnimationSource = { kind: "sequence" } | { kind: "atlas"; assetId: number; revision: number };
type AnimationExportFormat = "godot" | "pngSequence" | "gif";

export interface AnimationIntent {
  libraryId: string;
  source: AnimationSource;
  recipe: { looped: boolean; frames: Record<string, number>[]; caption?: AnimationCaption };
  format?: AnimationExportFormat;
}

const timingFields = [
  ["durationMs", "Duration (ms)", 1, 60_000],
  ["anchorX", "Anchor X", 0, 2048],
  ["anchorY", "Anchor Y", 0, 2048],
] as const;
const cropFields = [
  ["x", "Left (px)", 0, 4095],
  ["y", "Top (px)", 0, 4095],
  ["width", "Width (px)", 1, 2048],
  ["height", "Height (px)", 1, 2048],
] as const;
type Field = (typeof timingFields | typeof cropFields)[number][0];

interface Draft {
  key: number;
  asset?: AnimationAsset;
  values: Record<Field, string>;
}

export function AnimationPanel({
  libraryId,
  assets,
  initialAtlas,
  disabled,
  onExport,
  onPreview,
  install,
  status,
}: {
  libraryId: string;
  assets: AnimationAsset[];
  initialAtlas?: AnimationAsset;
  disabled: boolean;
  onExport: (intent: AnimationIntent) => void;
  onPreview: (intent: AnimationIntent) => Promise<unknown>;
  install?: AnimationInstallActions;
  status?: ReactNode;
}) {
  const [open, setOpen] = useState(Boolean(initialAtlas));
  const [mode, setMode] = useState<AnimationSource["kind"]>(initialAtlas ? "atlas" : "sequence");
  const [selected, setSelected] = useState(initialAtlas);
  const toggle = useRef<HTMLButtonElement>(null);
  const initialAssetId = initialAtlas?.id;
  useEffect(() => {
    if (initialAssetId && document.activeElement === document.body) toggle.current?.focus();
  }, [initialAssetId]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [looped, setLooped] = useState(true);
  const [format, setFormat] = useState<AnimationExportFormat>("godot");
  const [captionText, setCaptionText] = useState("");
  const [captionPosition, setCaptionPosition] = useState<CaptionPosition>("bottom");
  const [captionSize, setCaptionSize] = useState<CaptionSize>("medium");
  const captionPng = useMemo(
    () => (captionText.trim() ? rasterizeCaption(captionText) : null),
    [captionText],
  );
  const invalidCaption = Boolean(captionText.trim() && !captionPng);
  const nextKey = useRef(0);
  const atlas = mode === "atlas";
  const fields = atlas ? [...cropFields, ...timingFields] : timingFields;
  const available = initialAtlas && !assets.some(({ id }) => id === initialAtlas.id)
    ? [initialAtlas, ...assets]
    : assets;
  const selectedOnPage = available.some((asset) => asset.id === selected?.id);
  const valid = drafts.every((draft) =>
    fields.every(([field, , min, max]) => {
      const value = Number(draft.values[field]);
      return draft.values[field] !== "" && Number.isInteger(value) && value >= min && value <= max;
    }),
  );

  function move(index: number, direction: -1 | 1) {
    setDrafts((current) => {
      const next = [...current];
      const other = index + direction;
      [next[index], next[other]] = [next[other], next[index]];
      return next;
    });
  }

  function addFrame() {
    if (!selected) return;
    const draft: Draft = {
      key: nextKey.current++,
      asset: atlas ? undefined : selected,
      values: {
        x: "0",
        y: "0",
        width: "1",
        height: "1",
        durationMs: "100",
        anchorX: "0",
        anchorY: "0",
      },
    };
    setDrafts((current) => [...current, draft]);
  }

  function buildIntent(): AnimationIntent | null {
    if (invalidCaption || !valid || !drafts.length || (atlas && !selected)) return null;
    const source: AnimationSource =
      atlas && selected
        ? { kind: "atlas", assetId: selected.id, revision: 1 }
        : { kind: "sequence" };
    const frames = drafts.map((draft) => {
      const values = Object.fromEntries(
        fields.map(([field]) => [field, Number(draft.values[field])]),
      );
      return draft.asset ? { ...values, assetId: draft.asset.id, revision: 1 } : values;
    });
    const caption = captionPng
      ? { text: captionText, position: captionPosition, size: captionSize, rasterPng: captionPng }
      : undefined;
    return { libraryId, source, recipe: { looped, frames, ...(caption ? { caption } : {}) } };
  }
  const intent = buildIntent();

  return (
    <section className={open ? "visual-assets-tool visual-assets-tool-expanded" : "visual-assets-tool"} aria-label={t("Animation")}>
      <button
        type="button"
        className="ui-button"
        ref={toggle}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t("Animation")}
      </button>
      {open && (
        <form
          className="visual-assets-animation"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && intent) {
              onExport(format === "godot" ? intent : { ...intent, format });
            }
          }}
        >
          <div className="ui-toolbar">
            <select
              className="ui-select"
              aria-label={t("Animation source")}
              value={mode}
              disabled={disabled}
              onChange={(event) => {
                setMode(event.target.value === "atlas" ? "atlas" : "sequence");
                if (!initialAtlas) setSelected(undefined);
                setDrafts([]);
              }}
            >
              <option value="sequence">{t("Image sequence")}</option>
              <option value="atlas">{t("Sprite atlas")}</option>
            </select>
            <select
              className="ui-select"
              aria-label={t(atlas ? "Atlas image" : "Frame image")}
              disabled={disabled}
              value={selectedOnPage || atlas ? (selected?.id ?? "") : ""}
              onChange={(event) =>
                setSelected(available.find((asset) => asset.id === Number(event.target.value)))
              }
            >
              <option value="">{t("Select an image from this page")}</option>
              {atlas && selected && !selectedOnPage && (
                <option value={selected.id}>{selected.name}</option>
              )}
              {available.map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="ui-button"
              disabled={
                disabled || !selected || (!atlas && !selectedOnPage) || drafts.length >= 128
              }
              onClick={addFrame}
            >
              {t("Add frame")}
            </button>
            <label>
              <input
                type="checkbox"
                checked={looped}
                disabled={disabled}
                onChange={(event) => setLooped(event.target.checked)}
              />
              {t("Loop animation")}
            </label>
          </div>
          {atlas && (
            <p>
              {t(
                "Atlas coordinates start at the image’s top-left. Anchors start at each frame’s top-left.",
              )}
            </p>
          )}
          {drafts.map((draft, index) => (
            <fieldset
              key={draft.key}
              disabled={disabled}
              className="ui-card visual-assets-animation-frame"
            >
              <legend>
                {t("Frame")} {index + 1}
                {draft.asset && ` · ${draft.asset.name}`}
              </legend>
              <div className="ui-toolbar">
                {fields.map(([field, label, min, max]) => (
                  <label key={field}>
                    {t(label)}
                    <input
                      className="ui-input"
                      type="number"
                      required
                      min={min}
                      max={max}
                      value={draft.values[field]}
                      onChange={(event) => {
                        const value = event.target.value;
                        setDrafts((current) =>
                          current.map((item) =>
                            item.key === draft.key
                              ? { ...item, values: { ...item.values, [field]: value } }
                              : item,
                          ),
                        );
                      }}
                    />
                  </label>
                ))}
              </div>
              <div className="ui-toolbar">
                <button
                  type="button"
                  className="ui-button"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  {t("Move earlier")}
                </button>
                <button
                  type="button"
                  className="ui-button"
                  disabled={index === drafts.length - 1}
                  onClick={() => move(index, 1)}
                >
                  {t("Move later")}
                </button>
                <button
                  type="button"
                  className="ui-button"
                  onClick={() =>
                    setDrafts((current) => current.filter((item) => item.key !== draft.key))
                  }
                >
                  {t("Remove frame")}
                </button>
              </div>
            </fieldset>
          ))}
          <label>
            {t("Meme caption")}
            <textarea
              className="ui-input"
              value={captionText}
              rows={2}
              maxLength={240}
              disabled={disabled}
              onChange={(event) => setCaptionText(event.target.value)}
            />
          </label>
          {captionText.trim() && (
            <div className="ui-toolbar">
              <label>
                {t("Caption placement")}{" "}
                <select
                  className="ui-select"
                  value={captionPosition}
                  disabled={disabled}
                  onChange={(event) => setCaptionPosition(event.target.value as CaptionPosition)}
                >
                  <option value="top">{t("Caption at top")}</option>
                  <option value="center">{t("Caption in center")}</option>
                  <option value="bottom">{t("Caption at bottom")}</option>
                </select>
              </label>
              <label>
                {t("Caption size")}{" "}
                <select
                  className="ui-select"
                  value={captionSize}
                  disabled={disabled}
                  onChange={(event) => setCaptionSize(event.target.value as CaptionSize)}
                >
                  <option value="small">{t("Small caption")}</option>
                  <option value="medium">{t("Medium caption")}</option>
                  <option value="large">{t("Large caption")}</option>
                </select>
              </label>
            </div>
          )}
          {invalidCaption && (
            <p role="alert">
              {t("Shorten the caption to fit three lines, 120 characters and the image budget.")}
            </p>
          )}
          <AnimationPlayback
            key={JSON.stringify(intent)}
            intent={intent}
            disabled={disabled}
            onPreview={onPreview}
          />
          <div className="ui-toolbar">
            <label>
              {t("Animation export format")}
              <select
                className="ui-select"
                value={format}
                disabled={disabled}
                onChange={(event) => setFormat(event.target.value as AnimationExportFormat)}
              >
                <option value="godot">{t("Godot project")}</option>
                <option value="gif">{t("Animated GIF")}</option>
                <option value="pngSequence">{t("PNG frame sequence")}</option>
              </select>
            </label>
            {format === "gif" && (
              <p className="ui-muted">
                {t(
                  "GIF rounds frame durations to 10 ms (minimum 10 ms). Pixels below 50% opacity become transparent.",
                )}
              </p>
            )}
            <button
              type="submit"
              className="ui-button ui-button--primary"
              disabled={disabled || !intent}
            >
              {t("Choose folder and export")}
            </button>
          </div>
          {install && <AnimationInstall intent={intent} disabled={disabled} actions={install} />}
        </form>
      )}
      {status}
    </section>
  );
}
