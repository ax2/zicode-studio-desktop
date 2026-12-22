// Desktop implementation of the first-party SDK surface. Keep the host locale,
// Markdown renderer and authenticated Articles gateway shared across apps.
export * from "../../packages/studio-sdk";
export { getLocale, t, setLocale } from "./shared/i18n";
export { friendlyPluginError } from "./shared/hostErrors";
export { ReadOnlyMarkdown } from "./shared/ReadOnlyMarkdown";
export { isImeComposing } from "./shared/ime";
export * from "./shared/markdownFormatting";
export * from "./shared/markdownTextarea";
export { type ArticlesConfig, ArticlesHttpGateway } from "./features/articles/articlesStore";
export { PageHeaderActions } from "./shared/PageHeaderActions";
export { FirstRunGuide } from "./shared/FirstRunGuide";
export { ModelToolPicker, type ModelToolChoice, type ModelToolSelection } from "./shared/ModelToolPicker";
export { Select } from "./shared/Select";
export { downloadFile } from "./shared/download-file";
export { localizeHostError } from "./shared/hostErrors";
export { notifyNotesSyncLocalChange, watchNotesSyncLocalChanges } from "./shared/notes-sync-refresh";
export { NotesSyncTab } from "./features/settings/NotesSyncTab";
// @ts-expect-error Plain JavaScript viewer provided by the desktop shell.
export * as attachmentViewer from "../../public/ui/attachment-viewer.js";
// @ts-expect-error Plain JavaScript lightbox provided by the desktop shell.
export { initImageLightbox } from "../../public/ui/image-lightbox.js";
// @ts-expect-error Plain JavaScript Markdown renderer provided by the desktop shell.
export { initCodeCopyDelegation, renderMarkdown } from "../../public/ui/markdown.js";
