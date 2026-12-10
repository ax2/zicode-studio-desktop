import { useState } from "react";
import { t } from "../../shared/i18n";
import type { ToolSymbol } from "./manual-tool-result";

export function SymbolSearchResult({ symbols }: { symbols: ToolSymbol[] }) {
  const [notice, setNotice] = useState("");
  const [copying, setCopying] = useState(false);

  async function copySymbol(value: string, row: HTMLElement | null) {
    setCopying(true);
    setNotice("");
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Displayed text copied.");
    } catch {
      const glyph = row?.querySelector(".tool-symbol-value");
      const selection = window.getSelection();
      if (glyph?.isConnected && selection) {
        const range = document.createRange();
        range.selectNodeContents(glyph);
        selection.removeAllRanges();
        selection.addRange(range);
        setNotice("Copy failed. Text selected; use your system copy shortcut.");
      } else {
        setNotice("Could not copy the symbol.");
      }
    } finally {
      setCopying(false);
    }
  }

  if (!symbols.length) return <p>{t("No symbols matched.")}</p>;
  return <>
    <ul className="tool-symbol-list" aria-label={t("Matching symbols")}>
      {symbols.map(({ category, name, value }) => (
        <li key={JSON.stringify([category, name, value])} className="tool-symbol-item">
          <bdi className="tool-symbol-value">{value}</bdi>
          <div>
            <strong>{name}</strong>
            <div className="tool-center-source">{category}</div>
          </div>
          <button type="button" className="ui-button ui-button--secondary" aria-disabled={copying}
            aria-label={t("Copy symbol: {name}").replace("{name}", () => name)}
            onClick={event => {
              if (!copying) void copySymbol(value, event.currentTarget.closest("li"));
            }}>{t("Copy symbol")}</button>
        </li>
      ))}
    </ul>
    {notice && <p role="status">{t(notice)}</p>}
  </>;
}
