import { t } from "../i18n.js";

const browserModes = new Set(["web-url", "web-file", "web-shortcut", "pdf"]);
const notesModes = new Set(["notes-text", "notes-backup"]);

function decodeAssociatedEntry(data, mode) {
  const bytes = new Uint8Array(data);
  if (!bytes.length) return null;
  if (bytes.length < 4) throw new Error(t("Could not prepare desktop file data"));
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (length > 4096 || bytes.length < 4 + length) {
    throw new Error(t("Could not prepare desktop file data"));
  }
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + length)));
  if (header?.kind !== mode) throw new Error(t("Could not prepare desktop file data"));
  return { header, content: bytes.subarray(4 + length) };
}

export async function openAssociatedEntry({ invoke, shell, browser, notes, getTarget }) {
  const target = getTarget();
  const mode = await invoke("desktop_entry_mode");
  if (!browserModes.has(mode) && !notesModes.has(mode)) return false;
  const plugin = browserModes.has(mode) ? "com.zicode.browser" : "com.zicode.notes";
  if (getTarget() !== target) return true;
  await shell.activate(plugin, { focus: false });
  const current = () => target === getTarget() && shell.getActivePluginId() === plugin;
  if (!current()) return true;

  if (mode === "pdf") {
    await browser.openAssociatedPdf(current);
    return true;
  }
  const data = decodeAssociatedEntry(await invoke("take_associated_entry", { mode }), mode);
  if (!data || !current()) return true;
  if (mode === "web-url" || mode === "web-shortcut") {
    await browser.openSource(data.header.url, current);
  } else if (mode === "web-file") {
    // Local HTML is displayed as inert source. No file:// or active markup is exposed.
    await browser.showAssociatedHtml(data.header.name, new TextDecoder().decode(data.content), current);
  } else {
    await notes.openAssociatedFile(new File([data.content], data.header.name));
  }
  return true;
}
