import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StoreApi, UseBoundStore } from "zustand";
import { getLocale, t } from "../../shared/i18n";
import { isImeComposing } from "../../shared/ime";
import { ComposerToolbar } from "./ComposerToolbar";
import type { ImageItem } from "./imageLogic";
import {
  activeSlashQuery,
  computeSlashMatches,
  EMPTY_SLASH_STATE,
  type SlashCommand,
  type SlashMenuState,
  scopeLabel,
  titleCaseCommandName,
  typeLabel,
} from "./slashMenu";

type SpeechRecognitionInstance = {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: unknown) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  start(): void;
  abort(): void;
};

export interface QueuedMessages {
  steering?: string[];
  followUp?: string[];
}

export interface ComposerStore {
  queue: QueuedMessages;
  setQueue(queue: QueuedMessages): void;
  slash: SlashMenuState;
  setSlash(patch: Partial<SlashMenuState>): void;
  getCommands: () => SlashCommand[];
  setGetCommands(getCommands: () => SlashCommand[]): void;
  images: ImageItem[];
  imageKeys: string[];
  setImages(images: ImageItem[]): void;
  addImage(image: ImageItem): void;
  removeImageAt(index: number): void;
  imageBusy: number;
  setImageBusy(count: number): void;
  imagePickerOpen: boolean;
  setImagePickerOpen(open: boolean): void;
  pickerActions: {
    close(): void;
    chooseCamera(): void;
    chooseGallery(): void;
  } | null;
  setPickerActions(
    actions: ComposerStore["pickerActions"],
  ): void;
}

export type ComposerStoreHook = UseBoundStore<StoreApi<ComposerStore>>;

function clampSelectedIndex(index: number, length: number): number {
  return Math.min(index, Math.max(length - 1, 0));
}

function useLocaleVersion(): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const handler = () => setVersion((value) => value + 1);
    window.addEventListener("zicode:locale-changed", handler);
    return () => window.removeEventListener("zicode:locale-changed", handler);
  }, []);
  return version;
}

export function ComposerApp({
  store,
  onSubmit,
}: {
  store: ComposerStoreHook;
  onSubmit?: (options: { altKey: boolean }) => void;
}) {
  const queue = store((state) => state.queue);
  const slash = store((state) => state.slash);
  const images = store((state) => state.images);
  const imageKeys = store((state) => state.imageKeys);
  const imageBusy = store((state) => state.imageBusy);
  const imagePickerOpen = store((state) => state.imagePickerOpen);
  useLocaleVersion();
  const composingRef = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const cameraButtonRef = useRef<HTMLButtonElement | null>(null);
  const galleryButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const clearCompositionReset = () => {
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  };

  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState(false);
  const recognitionRef = useRef<{ abort(): void } | null>(null);
  const speechGlobals = globalThis as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  const SpeechRecognitionApi =
    speechGlobals.SpeechRecognition ?? speechGlobals.webkitSpeechRecognition;

  const startVoiceInput = () => {
    if (!SpeechRecognitionApi) return;
    if (recognitionRef.current) {
      recognitionRef.current.abort();
      recognitionRef.current = null;
      setListening(false);
      return;
    }
    const recognition = new SpeechRecognitionApi();
    recognition.lang = getLocale() === "zh-CN" ? "zh-CN" : "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const results = (
        event as {
          results?: Array<Array<{ transcript?: string }>>;
        }
      ).results;
      const transcript = results?.[0]?.[0]?.transcript;
      if (transcript && inputRef.current) {
        const cursor =
          inputRef.current.selectionStart ?? inputRef.current.value.length;
        inputRef.current.value =
          inputRef.current.value.slice(0, cursor) +
          transcript +
          inputRef.current.value.slice(cursor);
        inputRef.current.dispatchEvent(new Event("input", { bubbles: true }));
        inputRef.current.focus();
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setListening(false);
    };
    recognition.onerror = () => {
      recognitionRef.current = null;
      setListening(false);
      setVoiceError(true);
      setTimeout(() => setVoiceError(false), 3000);
    };
    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  };

  const queueItems = [
    ...(queue.steering ?? [])
      .map((message) => String(message ?? "").trim())
      .filter(Boolean)
      .map((message) => ({ label: t("Steering"), message })),
    ...(queue.followUp ?? [])
      .map((message) => String(message ?? "").trim())
      .filter(Boolean)
      .map((message) => ({ label: t("Follow-up"), message })),
  ];

  const updateSlashFromInput = (input: HTMLTextAreaElement) => {
    const state = store.getState();
    const computed = computeSlashMatches(input, state.getCommands());
    if (!computed) {
      state.setSlash(EMPTY_SLASH_STATE);
      return;
    }
    state.setSlash({
      open: true,
      query: computed.query,
      matches: computed.matches,
      selectedIndex: clampSelectedIndex(
        state.slash.selectedIndex,
        computed.matches.length,
      ),
    });
  };

  const selectSlashCommand = (
    index: number,
    input: HTMLTextAreaElement,
  ) => {
    const state = store.getState();
    const command = state.slash.matches[index];
    const active = activeSlashQuery(input);
    if (!command?.command || !active) return;
    const suffix = input.value.slice(active.end);
    input.value = `${command.command} ${suffix}`;
    input.setSelectionRange(command.command.length + 1, command.command.length + 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
    state.setSlash(EMPTY_SLASH_STATE);
  };

  useEffect(() => {
    if (!imagePickerOpen) return;
    (document.activeElement as HTMLElement | null)?.blur?.();
    cameraButtonRef.current?.focus({ preventScroll: true });
  }, [imagePickerOpen]);

  const onPickerKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      store.getState().pickerActions?.close();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [
      closeButtonRef.current,
      cameraButtonRef.current,
      galleryButtonRef.current,
    ].filter((element) => element !== null) as HTMLButtonElement[];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <>
      <form
        id="chat-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (composingRef.current) return;
          onSubmit?.({ altKey: false });
        }}
      >
        <div className="composer-card" id="composer-card">
          <div
            className={`skill-slash-menu${slash.open ? "" : " hidden"}`}
            id="skill-slash-menu"
            role="listbox"
            aria-label={t("Slash commands")}
          >
            <div className="skill-slash-heading">{t("Commands")}</div>
            {slash.matches.length === 0 ? (
              <div className="skill-slash-empty">{t("No matching commands")}</div>
            ) : (
              slash.matches.map((command, index) => {
                const isFirstSkill =
                  command.type === "skill" &&
                  index > 0 &&
                  slash.matches[index - 1]?.type !== "skill";
                return (
                  <button
                    type="button"
                    key={command.command}
                    id={`skill-slash-option-${index}`}
                    data-type={command.type}
                    className={`skill-slash-option${
                      index === slash.selectedIndex ? " selected" : ""
                    }${isFirstSkill ? " skill-slash-option--first-skill" : ""}`}
                    role="option"
                    aria-selected={index === slash.selectedIndex}
                    onMouseEnter={() =>
                      store.getState().setSlash({ selectedIndex: index })
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      if (inputRef.current) {
                        selectSlashCommand(index, inputRef.current);
                      }
                    }}
                  >
                  <span className="skill-slash-icon" aria-hidden="true">
                    {command.icon ?? (
                      <svg viewBox="0 0 24 24">
                        <path d="m12 2.8 8 4.6v9.2l-8 4.6-8-4.6V7.4l8-4.6Z" />
                        <path d="m4.3 7.6 7.7 4.5 7.7-4.5M12 12.1v8.7M8 5.1l8 4.6" />
                      </svg>
                    )}
                  </span>
                  <span className="skill-slash-name">
                    {titleCaseCommandName(command.name)}
                  </span>
                  <span className="skill-slash-description">
                    {command.description || typeLabel(command)}
                  </span>
                  <span className="skill-slash-scope">
                    {scopeLabel(command.scope)}
                  </span>
                  </button>
                );
              })
            )}
          </div>
          <div
            className={`image-previews${images.length === 0 && imageBusy === 0 ? " hidden" : ""}`}
            id="image-previews"
            aria-busy={imageBusy > 0}
          >
            {images.map((image, index) => (
              <div
                className="image-preview"
                key={imageKeys[index]}
              >
                <img
                  src={`data:${image.mimeType};base64,${image.data}`}
                  alt={t("Image ready to send")}
                />
                <button
                  type="button"
                  className="image-preview-remove"
                  aria-label={t("Remove image")}
                  onClick={() => store.getState().removeImageAt(index)}
                >
                  ✕
                </button>
              </div>
            ))}
            {imageBusy > 0 && (
              <div className="image-preview-status" role="status">
                {t("Preparing image…")}
              </div>
            )}
          </div>
          <textarea
            ref={inputRef}
            id="message-input"
            placeholder={t("Type a message, or use / to call a skill…")}
            aria-label={t("Message input")}
            role="combobox"
            autoComplete="off"
            enterKeyHint="send"
            rows={2}
            aria-autocomplete="list"
            aria-controls="skill-slash-menu"
            aria-expanded={slash.open}
            aria-activedescendant={
              slash.open && slash.matches.length > 0
                ? `skill-slash-option-${slash.selectedIndex}`
                : undefined
            }
            onCompositionStart={() => {
              clearCompositionReset();
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              clearCompositionReset();
              resetTimer.current = setTimeout(() => {
                composingRef.current = false;
                resetTimer.current = null;
              }, 0);
            }}
            onInput={(event) => {
              updateSlashFromInput(event.currentTarget);
            }}
            onClick={(event) => {
              updateSlashFromInput(event.currentTarget);
            }}
            onBlur={() => {
              queueMicrotask(() => store.getState().setSlash(EMPTY_SLASH_STATE));
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event.nativeEvent, composingRef.current)) return;
              const input = event.currentTarget;
              const state = store.getState();
              if (event.key === "Escape" && (state.slash.open || activeSlashQuery(input))) {
                event.preventDefault();
                state.setSlash(EMPTY_SLASH_STATE);
                return;
              }
              if (state.slash.open) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  if (state.slash.matches.length === 0) return;
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  const next =
                    (state.slash.selectedIndex + delta + state.slash.matches.length) %
                    state.slash.matches.length;
                  state.setSlash({ selectedIndex: next });
                  return;
                }
                if (event.key === "Home" || event.key === "End") {
                  event.preventDefault();
                  if (state.slash.matches.length === 0) return;
                  state.setSlash({
                    selectedIndex:
                      event.key === "Home" ? 0 : state.slash.matches.length - 1,
                  });
                  return;
                }
                if (
                  (event.key === "Enter" || event.key === "Tab") &&
                  state.slash.matches.length > 0
                ) {
                  event.preventDefault();
                  selectSlashCommand(state.slash.selectedIndex, input);
                  return;
                }
              }
              if (event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              onSubmit?.({ altKey: event.altKey });
            }}
          ></textarea>
          <ComposerToolbar
            imagePickerOpen={imagePickerOpen}
            hasDraft={() => Boolean(inputRef.current?.value)}
            clearDraft={() => {
              const input = inputRef.current;
              if (!input || composingRef.current) return;
              input.value = "";
              input.dispatchEvent(new Event("input", { bubbles: true }));
              input.focus();
            }}
            voice={{
              available: Boolean(SpeechRecognitionApi),
              listening,
              failed: voiceError,
              onToggle: startVoiceInput,
            }}
          />
          <div className={`queued-messages${queueItems.length ? "" : " hidden"}`} id="queued-messages" aria-live="polite">
            {queueItems.map((item) => (
              <div key={`${item.label}-${item.message}`} className="queued-msg">
                <span className="queued-msg-label">{item.label}</span>
                <span className="queued-msg-text">{item.message}</span>
              </div>
            ))}
          </div>
        </div>
      </form>
      {imagePickerOpen &&
        createPortal(
          <>
            <button
              type="button"
              className="composer-image-picker-backdrop"
              aria-label={t("Close photo options")}
              onClick={() => store.getState().pickerActions?.close()}
            />
            <section
              className="composer-image-picker"
              role="dialog"
              aria-modal="true"
              aria-labelledby="composer-image-picker-title"
              onKeyDown={onPickerKeyDown}
            >
              <header>
                <strong id="composer-image-picker-title">{t("Add a photo")}</strong>
                <button
                  type="button"
                  ref={closeButtonRef}
                  className="ui-icon-button ui-icon-button--ghost composer-image-picker-close"
                  aria-label={t("Close photo options")}
                  onClick={() => store.getState().pickerActions?.close()}
                >
                  ×
                </button>
              </header>
              <div className="composer-image-picker-actions">
                <button
                  type="button"
                  ref={cameraButtonRef}
                  className="ui-button ui-button--secondary"
                  onClick={() => store.getState().pickerActions?.chooseCamera()}
                >
                  {t("Take photo")}
                </button>
                <button
                  type="button"
                  ref={galleryButtonRef}
                  className="ui-button ui-button--secondary"
                  onClick={() => store.getState().pickerActions?.chooseGallery()}
                >
                  {t("Choose from photos")}
                </button>
              </div>
            </section>
          </>,
          document.body,
        )}
    </>
  );
}
