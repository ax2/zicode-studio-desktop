import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { findActiveOutlineId, type OutlineEntry } from "./notesLogic";

export function NotePreviewOutline({
  entries,
  collapsed,
  onToggle,
}: {
  entries: OutlineEntry[];
  collapsed: boolean;
  onToggle: () => void;
}) {
  const outlineListRef = useRef<HTMLOListElement | null>(null);
  const [activeOutlineId, setActiveOutlineId] = useState<string | null>(null);

  useEffect(() => {
    let frame = 0;
    const updateActive = () => {
      frame = 0;
      const items = entries
        .map((entry) => ({
          id: entry.id,
          top: document.getElementById(entry.id)?.getBoundingClientRect().top ?? 0,
        }))
        .filter((item) => item.top >= 0);
      // getBoundingClientRect().top is viewport-relative, so the reading
      // line sits at `line` pixels from the viewport top (viewportTop = 0).
      setActiveOutlineId(findActiveOutlineId(items, 0));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(updateActive);
    };
    updateActive();
    // Scroll events do not bubble, but a capture-phase document listener
    // catches scrolls from any scrollable container (the app main view
    // scrolls internally, not the window).
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true } as EventListenerOptions);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [entries]);

  useEffect(() => {
    if (!activeOutlineId) return;
    const list = outlineListRef.current;
    if (!list) return;
    // Only follow the active heading inside an independently scrollable
    // outline panel (the desktop sticky sidebar). On narrow layouts the
    // outline is a static block below the article, so scrolling it into
    // view on open would yank the reader away from the note toolbar and
    // content (the toolbar ends up tucked under the session header).
    const listStyle = getComputedStyle(list);
    const independentlyScrollable =
      list.scrollHeight > list.clientHeight + 1 &&
      (listStyle.overflowY === "auto" || listStyle.overflowY === "scroll");
    if (!independentlyScrollable) return;
    const item = Array.from(list.querySelectorAll<HTMLElement>("li[data-outline-id]")).find(
      (entry) => entry.getAttribute("data-outline-id") === activeOutlineId,
    );
    item?.scrollIntoView?.({ block: "nearest" });
  }, [activeOutlineId]);

  return (
    <nav className="notes-outline" aria-label={t("Outline")}>
      <div className="notes-outline-header">
        <h2>{t("Outline")}</h2>
        <button
          type="button"
          className="notes-outline-toggle"
          aria-expanded={!collapsed}
          aria-controls="notes-outline-list"
          title={collapsed ? t("Expand outline") : t("Collapse outline")}
          aria-label={
            collapsed
              ? `${t("Expand outline")} (${entries.length})`
              : `${t("Collapse outline")} (${entries.length})`
          }
          onClick={onToggle}
        >
          <span className="notes-outline-chevron" aria-hidden="true">
            <svg
              viewBox="0 0 12 12"
              width="12"
              height="12"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              {collapsed ? <path d="M4 2l4 4-4 4" /> : <path d="M2 4l4 4 4-4" />}
            </svg>
          </span>
        </button>
      </div>
      <ol
        id="notes-outline-list"
        ref={outlineListRef}
        hidden={collapsed}
        onKeyDown={(event) => {
          const items = Array.from(
            outlineListRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [],
          );
          if (items.length === 0) return;
          if (event.key === "Home") {
            event.preventDefault();
            items[0]?.focus();
            return;
          }
          if (event.key === "End") {
            event.preventDefault();
            items[items.length - 1]?.focus();
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
            return;
          }
          event.preventDefault();
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const next =
            event.key === "ArrowDown"
              ? (current + 1) % items.length
              : (current - 1 + items.length) % items.length;
          items[next]?.focus();
        }}
      >
        {entries.map((entry) => (
          <li
            key={entry.id}
            data-outline-id={entry.id}
            className={`notes-outline-level-${entry.level}${
              entry.id === activeOutlineId ? " active" : ""
            }`}
          >
            <button
              type="button"
              title={entry.text}
              translate="no"
              aria-current={entry.id === activeOutlineId ? "location" : undefined}
              onClick={() =>
                document
                  .getElementById(entry.id)
                  ?.scrollIntoView?.({ behavior: "smooth", block: "start" })
              }
            >
              {entry.text}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
