import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { isImeComposing } from "../../shared/ime";

interface ComposerToolbarProps {
  imagePickerOpen: boolean;
  hasDraft(): boolean;
  clearDraft(): void;
  voice: { available: boolean; listening: boolean; failed: boolean; onToggle(): void };
}

export function ComposerToolbar({
  imagePickerOpen,
  hasDraft,
  clearDraft,
  voice,
}: ComposerToolbarProps) {
  const [open, setOpen] = useState(false);
  const [canClear, setCanClear] = useState(false);
  const options = useRef<HTMLDivElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const commandButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    commandButton.current?.focus({ preventScroll: true });
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && !options.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || isImeComposing(event) ||
          !(event.target instanceof Node) || !options.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      moreButton.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape, true);
    };
  }, [open]);

  const voiceLabel = !voice.available
    ? t("Voice input unavailable")
    : voice.failed
      ? t("Voice input failed")
      : voice.listening
        ? t("Listening")
        : t("Voice input");

  return (
    <div className="composer-toolbar">
      <div className="composer-toolbar-left">
        <button
          type="button"
          className="ui-icon-button ui-icon-button--ghost input-icon-btn"
          id="attach-btn"
          title={t("Attach image")}
          aria-label={t("Attach image")}
          aria-haspopup="dialog"
          aria-expanded={imagePickerOpen}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m20 11-8.5 8.5a5 5 0 0 1-7.1-7.1l9.2-9.2a3.5 3.5 0 0 1 5 5l-9.3 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
          </svg>
        </button>
        <div
          className="composer-more"
          ref={options}
        >
          <button
            type="button"
            className="ui-icon-button ui-icon-button--ghost input-icon-btn composer-more-toggle"
            ref={moreButton}
            aria-label={t("More actions")}
            aria-expanded={open}
            aria-controls="composer-more-actions"
            aria-describedby={voice.listening || voice.failed ? "composer-voice-status" : undefined}
            onClick={() => {
              if (!open) setCanClear(hasDraft());
              setOpen(!open);
            }}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="19" cy="12" r="1.75" />
            </svg>
          </button>
          <div className="composer-more-panel" id="composer-more-actions" hidden={!open}>
            <button
              type="button"
              id="command-btn"
              ref={commandButton}
              className="ui-button ui-button--ghost"
              title={t("Commands (Ctrl+Shift+P)")}
              aria-label={t("Open commands")}
              onClickCapture={() => {
                // The native command launcher captures the current focus before opening.
                if (open) moreButton.current?.focus({ preventScroll: true });
              }}
              onClick={() => setOpen(false)}
            >
              {t("Commands")}
            </button>
            <button
              type="button"
              id="mic-btn"
              className="ui-button ui-button--ghost input-mic-btn"
              aria-pressed={voice.listening}
              aria-label={voiceLabel}
              disabled={!voice.available}
              onClick={voice.onToggle}
            >
              {voiceLabel}
            </button>
            {canClear ? (
              <button
                type="button"
                className="ui-button ui-button--ghost input-clear-btn"
                onClick={() => {
                  clearDraft();
                  setCanClear(false);
                  setOpen(false);
                }}
              >
                {t("Clear input")}
              </button>
            ) : null}
          </div>
        </div>
        <span className="composer-voice-status" id="composer-voice-status" role="status" hidden={!voice.listening && !voice.failed}>
          {voiceLabel}
        </span>
        <input type="file" id="image-input" accept="image/*" multiple hidden />
      </div>
      <div className="composer-settings">
        <div className="model-dropdown" id="model-dropdown">
          <button
            type="button"
            className="ui-button ui-button--sm ui-button--ghost model-dropdown-btn"
            id="model-dropdown-btn"
            title={`${t("Switch model")} (Ctrl+M)`}
            aria-haspopup="listbox"
            aria-expanded="false"
          >
            <span className="model-dropdown-label" id="model-dropdown-label">
              {t("Model")}
            </span>
            <svg className="model-dropdown-chevron" width="10" height="6" viewBox="0 0 10 6" fill="none" aria-hidden="true">
              <path d="M1 1L5 5L9 1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="model-dropdown-menu hidden" id="model-dropdown-menu" />
        </div>
        <button
          type="button"
          className="thinking-tag off"
          id="thinking-btn"
          title={`${t("Thinking effort controls reasoning depth. Click to cycle.")} (Ctrl+T)`}
          aria-label={t("Thinking effort: off. Click to cycle reasoning depth.")}
        >
          {t("Think off")}
        </button>
      </div>
      <div className="composer-submit">
        <button
          type="submit"
          id="send-btn"
          className="ui-button ui-button--primary"
          title={t("Send message")}
          aria-label={t("Send message")}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="12" x2="12" y1="19" y2="5" />
            <polyline points="5 12 12 5 19 12" />
          </svg>
          <span className="composer-submit-label">{t("Send")}</span>
        </button>
        <button
          type="button"
          id="abort-btn"
          className="ui-button ui-button--danger hidden"
          title={t("Abort (Esc)")}
          aria-label={t("Abort (Esc)")}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="4" y="4" width="16" height="16" rx="2" />
          </svg>
          <span className="composer-submit-label">{t("Stop")}</span>
        </button>
      </div>
      <div className="composer-send-feedback" role="status">
        <span id="composer-working-status" hidden>{t("Working…")}</span>
        <span id="composer-send-error" hidden>{t("Message not sent. Use Send to retry.")}</span>
      </div>
    </div>
  );
}
