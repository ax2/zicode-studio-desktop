import { useMemo, useRef, useState, useEffect } from "react";
import { t } from "../../shared/i18n";
import { resultTextFields } from "./tool-result-text";

// WebView2 can select an offscreen range in a read-only textarea without scrolling.
// Measure the same wrapping width, including tabs and fixed-column output.
function revealMatch(node: HTMLTextAreaElement, start: number, end: number) {
  node.focus();
  node.setSelectionRange(start, end);
  if (node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth) return;
  const style = getComputedStyle(node);
  const mirror = document.createElement("div");
  Object.assign(mirror.style, {
    position: "fixed", visibility: "hidden", pointerEvents: "none", top: "0", left: "0",
    boxSizing: "border-box", width: `${node.clientWidth}px`, padding: style.padding,
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, wordBreak: style.wordBreak,
    tabSize: style.tabSize,
  });
  const mark = document.createElement("span");
  mark.textContent = node.value.slice(start, end);
  mirror.append(node.value.slice(0, start), mark, node.value.slice(end));
  document.body.append(mirror);
  try {
    node.scrollTop = mark.offsetTop - (node.clientHeight - mark.offsetHeight) / 2;
    node.scrollLeft = mark.offsetLeft - (node.clientWidth - mark.offsetWidth) / 2;
  } finally {
    mirror.remove();
  }
}

export function ToolResultText({ text, fixedColumns = false }: { text: string; fixedColumns?: boolean }) {
  const fields = useMemo(() => fixedColumns ? [] : resultTextFields(text), [text, fixedColumns]);
  const [selected, setSelected] = useState("");
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [match, setMatch] = useState(-1);
  const search = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState("");
  const [copying, setCopying] = useState(false);
  const output = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  const value = selected === "" ? text : fields[Number(selected)]?.text ?? text;
  // Textarea offsets use LF even when copying must preserve the original CRLF.
  const displayed = useMemo(() => finding ? value.replace(/\r\n?/g, "\n") : "", [finding, value]);
  const total = useMemo(() => {
    if (!query) return 0;
    let count = 0;
    for (let at = displayed.indexOf(query); at >= 0; at = displayed.indexOf(query, at + query.length)) count++;
    return count;
  }, [displayed, query]);
  function find(direction: number) {
    const node = output.current;
    if (!node || !total) return;
    const next = match < 0 ? (direction > 0 ? 0 : total - 1) : (match + direction + total) % total;
    let start = displayed.indexOf(query);
    for (let i = 0; i < next; i++) start = displayed.indexOf(query, start + query.length);
    setMatch(next);
    revealMatch(node, start, start + query.length);
  }
  function closeSearch() {
    setFinding(false);
    setQuery("");
    setMatch(-1);
    output.current?.setSelectionRange(0, 0);
    toggle.current?.focus();
  }
  function selectText() { output.current?.focus(); output.current?.select(); }
  async function copy() {
    const current = ++generation.current;
    setCopying(true); setNotice("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      if (current === generation.current) setNotice("Displayed text copied.");
    } catch {
      if (current === generation.current) {
        selectText(); setNotice("Copy failed. Text selected; use your system copy shortcut.");
      }
    } finally { if (current === generation.current) setCopying(false); }
  }
  return <>
    {fields.length > 0 && <label className="tool-input-field">{t("Result text view")}
      <select className="ui-select" value={selected} disabled={copying} onChange={event => {
        setSelected(event.target.value); setNotice("");
        setQuery("");
        setMatch(-1);
        output.current?.setSelectionRange(0, 0);
      }}>
        <option value="">{t("Complete result")}</option>
        {fields.map((field, index) => <option key={field.key} value={String(index)}>
          {t("Text field: {name}").replace("{name}", field.key)}
        </option>)}
      </select>
    </label>}
    {selected !== "" && <p className="tool-center-source">{t("This view changes display and copying only. Save and send actions use the complete result.")}</p>}
    {finding && <div className="ui-toolbar tool-result-find">
      <input type="search" ref={search} className="ui-input" aria-label={t("Find in displayed text")}
        placeholder={t("Find in displayed text")} value={query} autoComplete="off" spellCheck={false}
        onChange={event => {
          setQuery(event.target.value);
          setMatch(-1);
          output.current?.setSelectionRange(0, 0);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeSearch();
            return;
          }
          if (event.key !== "Enter") return;
          event.preventDefault();
          find(event.shiftKey ? -1 : 1);
        }} />
      <span role="status">{query && (total ? `${match + 1} / ${total}` : t("No matches"))}</span>
      <div className="ui-toolbar">
      <button type="button" className="ui-button ui-button--secondary" disabled={!total} onClick={() => find(-1)}>{t("Previous match")}</button>
      <button type="button" className="ui-button ui-button--secondary" disabled={!total} onClick={() => find(1)}>{t("Next match")}</button>
      </div>
    </div>}
    <textarea ref={output} data-tool-result onKeyDown={event => {
      if (!finding || event.nativeEvent.isComposing) return;
      if (event.key === "Escape" || event.key === "F3") {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") closeSearch();
        else find(event.shiftKey ? -1 : 1);
      }
    }} className={fixedColumns ? "ui-textarea tool-result tool-result--fixed-columns" : "ui-textarea tool-result"} readOnly rows={8} wrap={fixedColumns ? "off" : undefined}
      aria-label={t("Tool result")} value={value} spellCheck={false} />
    <div className="ui-toolbar tool-result-actions">
      <button type="button" className="ui-button ui-button--secondary" ref={toggle} aria-expanded={finding}
        onClick={() => {
          if (finding) return closeSearch();
          setFinding(true);
          requestAnimationFrame(() => search.current?.focus());
        }}>{t("Find in displayed text")}</button>
      <button type="button" className="ui-button ui-button--secondary" disabled={copying}
        onClick={() => { void copy(); }}>{t("Copy displayed text")}</button>
      <button type="button" className="ui-button ui-button--secondary" onClick={selectText}>{t("Select result text")}</button>
    </div>
    {notice && <p role="status">{t(notice)}</p>}
  </>;
}
