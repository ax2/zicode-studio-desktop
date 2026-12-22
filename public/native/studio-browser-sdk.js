// Studio SDK 1.0 facade for the native JavaScript browser shell.
export { getLocale, setLocale, t } from "../i18n.js";
export { copyText } from "../ui/copy.js";
export { createInertDocument } from "../ui/inert-document.js";
export { renderMarkdown } from "../ui/markdown.js";
export { ArtifactGateway } from "./plugins/artifact-gateway.js";
export { NotesGateway } from "./plugins/notes-gateway.js";
export { openSavedArtifact } from "./features/artifact-navigation.js";
export { randomId } from "./utils/random-id.js";

export function browserHost() {
  const tauri = globalThis.__TAURI__;
  return {
    invoke: tauri?.core?.invoke,
    listen: tauri?.event?.listen,
    nativeWindow: tauri?.window?.getCurrentWindow?.(),
  };
}
