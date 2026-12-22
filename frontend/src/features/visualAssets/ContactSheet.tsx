import { createContext, useContext, useState, type ReactNode } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./AssetLibrary";

type Source = { id: number; name: string };
type Preview = { base64: string; digest: string };
const limit = 16;
const Sheet = createContext<{
  items: Source[];
  disabled: boolean;
  change(items: Source[]): void;
} | null>(null);

export function SheetChoice({ asset }: { asset: Source }) {
  const sheet = useContext(Sheet);
  if (!sheet) return null;
  const { items, disabled, change } = sheet;
  const position = items.findIndex(item => item.id === asset.id);
  return <label>
    <input type="checkbox" checked={position >= 0} aria-label={t("Add to contact sheet") + " · " + asset.name}
      disabled={disabled || (position < 0 && items.length >= limit)}
      onChange={() => change(position < 0 ? [...items, { id: asset.id, name: asset.name }] : items.filter(item => item.id !== asset.id))} />
    {position < 0 ? t("Add to contact sheet") : t("Contact sheet") + " · " + (position + 1)}
  </label>;
}

function message(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  const missing = /^contact_sheet_missing_(\d+)$/.exec(code);
  if (missing) return t("Image {n} is unavailable. Reconnect it or remove it from the sheet.").replace("{n}", missing[1]);
  if (code === "contact_sheet_exists") return t("File already exists. Choose another PNG name.");
  if (code === "contact_sheet_changed") return t("Images changed. Preview the contact sheet again.");
  return t("Could not prepare or save the contact sheet. Try again.");
}

export function ContactSheet({ invoke, workspaceId, libraryId, disabled, children }: {
  invoke: Invoke; workspaceId: string; libraryId?: string; disabled: boolean; children: ReactNode;
}) {
  const [active, setActive] = useState(false);
  const [items, setItems] = useState<Source[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const locked = disabled || pending || !libraryId;
  function change(next: Source[]) {
    setItems(next);
    setPreview(undefined);
    setNotice("");
  }
  async function run(save: boolean) {
    if (locked || !items.length || (save && !preview)) return;
    setPending(true);
    setNotice("");
    try {
      const result = await invoke("visual_assets_control", { workspaceId, request: {
        kind: "contactSheet", libraryId, ids: items.map(item => item.id),
        ...(save ? { confirmedDigest: preview?.digest } : {}),
      } }) as Preview & { saved?: boolean; cancelled?: boolean };
      if (save) {
        if (!result.saved && !result.cancelled) throw Error();
        setNotice(result.saved ? t("Contact sheet saved.") : t("Save cancelled."));
      } else {
        if (!result.base64 || !result.digest) throw Error();
        setPreview(result);
      }
    } catch (error) {
      if (String(error).includes("contact_sheet_changed") || String(error).includes("contact_sheet_missing_")) setPreview(undefined);
      setNotice(message(error));
    } finally {
      setPending(false);
    }
  }
  if (!libraryId) return <>{children}</>;
  return <>
    <section className="visual-contact-sheet" aria-label={t("Contact sheet")}>
      <div className="ui-toolbar">
        <button type="button" className="ui-button" aria-expanded={active} disabled={locked}
          onClick={() => { change([]); setActive(!active); }}>
          {active ? t("Exit selection") : t("Create contact sheet")}
        </button>
        {active && <>
          <span>{items.length} / {limit}</span>
          <button type="button" className="ui-button" disabled={locked || !items.length} onClick={() => change([])}>{t("Clear selection")}</button>
          <button type="button" className="ui-button ui-button--primary" disabled={locked || !items.length}
            onClick={() => void run(!!preview)}>{preview ? t("Save PNG as…") : t("Preview contact sheet")}</button>
        </>}
      </div>
      {active && <>
        <span>{t("Choose up to 16 images in order. The PNG includes numbers only, without filenames or paths.")}</span>
        {items.length > 0 && <div className="ui-toolbar">
          {items.map(({ id, name }, index) => <button type="button" className="ui-button ui-button--secondary"
            key={id} disabled={locked} title={t("Remove from sheet") + " · " + name}
            onClick={() => change(items.filter(item => item.id !== id))}>
            <bdi>{index + 1} · {name}</bdi> ×
          </button>)}
        </div>}
        {preview && <img src={"data:image/png;base64," + preview.base64} alt={t("Contact sheet preview")} />}
        <span role="status">{pending ? t("Preparing contact sheet…") : notice}</span>
      </>}
    </section>
    <Sheet.Provider value={active ? { items, disabled: locked, change } : null}>{children}</Sheet.Provider>
  </>;
}
