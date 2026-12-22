import { useLayoutEffect, useRef, useState } from "react";
import { t } from "@zicode/studio-sdk";

interface Props {
  assetId: number;
  name: string;
  tags: string[];
  disabled: boolean;
  onSave: (previous: string[], tags: string[]) => Promise<void>;
  onSaved: (restoreEditFocus: boolean) => void;
  onFilter: (tag: string) => void;
}

export function AssetTags({ assetId, name, tags, disabled, onSave, onSaved, onFilter }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  useLayoutEffect(() => {
    if (editing || disabled || !restoreFocus.current) return;
    restoreFocus.current = false;
    const button = editButton.current;
    if (button && button.ownerDocument.activeElement === button.ownerDocument.body) button.focus();
  }, [editing, disabled]);

  function editorOwnsFocus() {
    const form = input.current?.form;
    if (!form) return false;
    const active = form.ownerDocument.activeElement;
    return form.contains(active) || active === form.ownerDocument.body;
  }

  function cancelEdit() {
    restoreFocus.current = editorOwnsFocus();
    setDraft(null);
  }

  async function save(value: string) {
    setSaving(true);
    setError("");
    try {
      await onSave(
        tags,
        value
          .split(/[,，]/)
          .map((part) => part.trim())
          .filter(Boolean),
      );
      const restoreEditFocus = editorOwnsFocus();
      setDraft(null);
      onSaved(restoreEditFocus);
    } catch (reason) {
      const code = String(reason);
      setError(
        t(
          code.includes("visual_assets_tags_changed") ||
            code.includes("visual_assets_library_changed")
            ? "Tags changed elsewhere. Refresh before editing again."
            : code.includes("visual_assets_invalid_tags")
              ? "Use up to 16 tags, each at most 32 characters."
              : "Could not save tags. Try again.",
        ),
      );
    } finally {
      setSaving(false);
    }
  }
  if (draft === null) {
    return (
      <div className="ui-toolbar">
        {tags.map((tag) => (
          <button
            key={tag}
            type="button"
            className="ui-button ui-button--sm ui-button--ghost"
            disabled={disabled}
            onClick={() => onFilter(tag)}
          >
            {tag}
          </button>
        ))}
        <button
          ref={editButton}
          data-edit-asset-tags={assetId}
          type="button"
          className="ui-button ui-button--sm"
          disabled={disabled}
          aria-label={t("Edit tags for {name}").replace("{name}", () => name)}
          onClick={() => {
            setError("");
            setDraft(tags.join(", "));
          }}
        >
          {t("Edit tags")}
        </button>
      </div>
    );
  }
  return (
    <form
      className="ui-toolbar"
      onSubmit={(event) => {
        event.preventDefault();
        void save(draft);
      }}
    >
      <input
        ref={input}
        className="ui-input"
        aria-label={t("Tags separated by commas")}
        placeholder={t("Tags separated by commas")}
        value={draft}
        maxLength={16 * (32 * 2 + 2)}
        disabled={saving}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="submit" className="ui-button ui-button--sm" disabled={disabled || saving}>
        {t("Save tags")}
      </button>
      <button
        type="button"
        className="ui-button ui-button--sm"
        disabled={saving}
        onClick={cancelEdit}
      >
        {t("Cancel")}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
