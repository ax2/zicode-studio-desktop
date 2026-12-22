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
