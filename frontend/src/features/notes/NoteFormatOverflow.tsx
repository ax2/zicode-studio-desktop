import { type ReactNode, useEffect, useRef } from "react";
import { t } from "../../shared/i18n";
import { Icon } from "./NotesControls";
import { ICONS } from "./notesLogic";

export function NoteFormatOverflow({ children }: { children: ReactNode }) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const panel = details.current;
      if (panel?.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);

  return <details className="notes-format-overflow" ref={details}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || !event.currentTarget.open) return;
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
    <summary className="notes-format-btn" aria-label={t("Markdown formatting")} title={t("Markdown formatting")}>
      <Icon svg={ICONS.more} />
    </summary>
    <div className="notes-format-options" onClick={event => {
      if (event.target instanceof Element && event.target.closest("button") && details.current) details.current.open = false;
    }}>{children}</div>
  </details>;
}
