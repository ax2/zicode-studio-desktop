import { useEffect, useRef, useState } from "react";
import { toolDirectoryDisplay } from "../../../../public/native/plugins/tool-directory-display.js";
import { t } from "../../shared/i18n";
import { isImeComposing } from "../../shared/ime";
import { type DirectoryItem, type ManualToolApi, type ToolDirectoryView, type ToolPage, manualToolError } from "../toolCenter/manual-tools";
import { toolCategoryTitle } from "../toolCenter/tool-categories";
import { pageEnabledIndex } from "./palette-navigation";
import type { ToolAccessScope } from "./tool-access";

export interface ToolCommandSource {
  api: ManualToolApi;
  scope: ToolAccessScope;
  onOpen(tool: DirectoryItem, revision: string): void;
}

export function ToolCommandPicker({ api, scope, onOpen }: ToolCommandSource) {
  const [query, setQuery] = useState("");
  const [view, setView] = useState<ToolDirectoryView>("all");
  const [source, setSource] = useState("");
  const [category, setCategory] = useState("");
  const [cursor, setCursor] = useState<{ offset: number; revision: string | null; accessRevision?: number | null }>({ offset: 0, revision: null });
  const [page, setPage] = useState<ToolPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const options = loading ? [] : page?.items.map(tool => ({ disabled: tool.kind === "view-operation" && !tool.enabled })) ?? [];
  const active = options[selected] && !options[selected].disabled ? selected : pageEnabledIndex(options, -1, 1, 1);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const refresh = () => {
      setPage(null); setLoading(true); setCursor({ offset: 0, revision: null });
      input.current?.focus();
    };
    window.addEventListener("zicode:plugin-catalog-changed", refresh);
    return () => window.removeEventListener("zicode:plugin-catalog-changed", refresh);
  }, []);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true); setPage(null); setError(""); setSelected(0);
    const timer = setTimeout(() => {
      void api.searchTools(scope.sceneId, { query, ...cursor, view, workspaceId: scope.workspaceId, includeViewOperations: true,
        ...(source ? { pluginId: source } : {}), ...(category ? { categoryId: category } : {}) }, controller.signal)
        .then(value => { if (active) setPage(value); })
        .catch(reason => {
          if (!active) return;
          if (cursor.revision && reason && typeof reason === "object" && "code" in reason && reason.code === "catalog_changed") {
            setCursor({ offset: 0, revision: null });
          } else setError(manualToolError(reason));
        })
        .finally(() => { if (active) setLoading(false); });
    }, 200);
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [api, scope.sceneId, scope.workspaceId, query, view, source, category, cursor]);
  useEffect(() => {
    if (active >= 0) document.getElementById(`tool-command-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  function reset() { setPage(null); setLoading(true); setCursor({ offset: 0, revision: null }); }
  function move(offset: number) {
    if (!page || loading) return;
    setLoading(true); setPage(null);
    setCursor({ offset, revision: page.revision, accessRevision: page.accessRevision });
    input.current?.focus();
  }
  function open(index: number) {
    if (page?.items[index] && options[index] && !options[index].disabled) onOpen(page.items[index], page.revision);
  }
  return <>
    <input ref={input} className="command-palette-search" type="search" value={query} maxLength={128}
      aria-label={t("Search individual tools")} placeholder={t("Search tool names or uses")}
      role="combobox" aria-expanded="true" aria-controls="tool-command-results"
      aria-activedescendant={active >= 0 ? `tool-command-${active}` : undefined}
      onChange={event => { setQuery(event.target.value); reset(); }}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        if (isImeComposing(event.nativeEvent, composing.current) || loading || !page) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          setSelected(pageEnabledIndex(options, active, event.key === "ArrowDown" ? 1 : -1, 1));
        } else if (event.key === "Enter") { event.preventDefault(); open(active); }
        else if (event.key === "PageDown" && page.nextOffset !== null) { event.preventDefault(); move(page.nextOffset); }
        else if (event.key === "PageUp" && cursor.offset > 0) { event.preventDefault(); move(Math.max(0, cursor.offset - 40)); }
      }} />
    <fieldset className="ui-toolbar command-palette-tabs" aria-label={t("Tool list")}>
      {(["all", "favorites", "recent"] as const).map(value => <button key={value} type="button" className="ui-button ui-button--secondary"
        aria-pressed={view === value} onClick={() => { setView(value); reset(); input.current?.focus(); }}>
        {t(value === "all" ? "All tools" : value === "favorites" ? "Favorite tools" : "Recently used tools")}
      </button>)}
    </fieldset>
    {(page?.sources || page?.categories) && <div className="command-palette-filters">
      {page.sources && <select className="ui-select" aria-label={t("Tool source")} value={source} onChange={event => {
        setSource(event.target.value); reset(); input.current?.focus();
      }}>
        <option value="">{t("All tool sources")}</option>
        {source && !page.sources.some(item => item.pluginId === source) && <option value={source}>{t("Source unavailable in this list")}</option>}
        {page.sources.map(item => {
          const { title, sourceLabel, sourceId } = toolDirectoryDisplay(item);
          return <option key={item.pluginId} value={item.pluginId}>
            {title}{sourceLabel ? ` · ${sourceLabel}` : ""}{sourceId ? ` · ${sourceId}` : ""} · {item.count}{item.enabled ? "" : ` · ${t("Plugin is disabled")}`}
          </option>;
        })}
      </select>}
      {page.categories && <select className="ui-select" aria-label={t("Tool category")} value={category} onChange={event => {
        setCategory(event.target.value); reset(); input.current?.focus();
      }}>
        <option value="">{t("All tool categories")}</option>
        {category && !page.categories.some(item => item.id === category) && <option value={category}>{t("Category unavailable in this list")}</option>}
        {page.categories.map(item => <option key={item.id} value={item.id}>{toolCategoryTitle(item.id)} · {item.count}</option>)}
      </select>}
    </div>}
    <p className="command-palette-count" role="status" aria-live="polite">{loading ? t("Loading tools…") : page ? t("{count} tools").replace("{count}", String(page.total)) : ""}</p>
    {error && <div role="alert">{t(error)} <button type="button" className="ui-button ui-button--secondary" onClick={reset}>{t("Reload tools")}</button></div>}
    <div id="tool-command-results" className="command-palette-results" role="listbox" tabIndex={-1} aria-label={t("Individual tools")} aria-busy={loading}>
      {!loading && page?.items.map((tool, index) => {
        const { title, applicationName, sourceLabel, sourceId } = toolDirectoryDisplay(tool);
        return <button key={tool.toolId} type="button" role="option" tabIndex={-1} id={`tool-command-${index}`}
        disabled={options[index].disabled}
        aria-selected={active === index} aria-posinset={cursor.offset + index + 1} aria-setsize={page.total}
        className={`command-item${active === index ? " selected" : ""}`} onMouseEnter={() => { if (!options[index].disabled) setSelected(index); }} onClick={() => open(index)}>
        <span className="command-icon" aria-hidden="true">⌘</span><span className="command-copy">
          <span className="command-label">{title}</span>
          <span className="command-desc">{sourceLabel ? `${sourceLabel} · ` : ""}{applicationName} · {tool.version}{tool.kind === "view-operation" ? ` · ${t("Opens in application")}` : ""}{tool.enabled ? "" : ` · ${t("Plugin is disabled")}`}</span>
          {sourceId && <span className="command-desc command-tool-source">{sourceId}</span>}
        </span>
      </button>;
      })}
      {!loading && page?.total === 0 && <p className="command-empty">{t("No matching tools")}</p>}
    </div>
    {page && page.total > 40 && <nav className="ui-toolbar" aria-label={t("Tool pages")}>
      <button type="button" className="ui-button ui-button--secondary" disabled={loading || cursor.offset === 0} onClick={() => move(Math.max(0, cursor.offset - 40))}>{t("Previous")}</button>
      <span>{Math.floor(cursor.offset / 40) + 1} / {Math.ceil(page.total / 40)}</span>
      <button type="button" className="ui-button ui-button--secondary" disabled={loading || page.nextOffset === null} onClick={() => move(page.nextOffset ?? 0)}>{t("Next")}</button>
    </nav>}
    <footer className="command-palette-footer">{t("Opening does not execute a tool. Use Enter to open; Esc to cancel.")}</footer>
  </>;
}
