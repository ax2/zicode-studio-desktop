import type { Ref } from "react";
import { t } from "../../shared/i18n";

interface LayoutHeaderProps {
  layoutHeading: Ref<HTMLHeadingElement>;
  onHistory?: () => void;
  onReset: () => void;
}

export function IdPhotoLayoutHeader({ layoutHeading, onHistory, onReset }: LayoutHeaderProps) {
  return (
    <header className="idphoto-header">
      <div>
        <h1 ref={layoutHeading} tabIndex={-1}>
          {t("ID Photo Layout")}
        </h1>
        <p>
          {t(
            "Choose a template and print sheet, optionally replace the background, then generate a ready-to-print sheet. Download the PNG or open it in a new tab.",
          )}
        </p>
      </div>
      <div className="ui-toolbar">
        {onHistory && (
          <button
            type="button"
            className="ui-button ui-button--secondary idphoto-history-open"
            onClick={onHistory}
          >
            {t("Saved layouts")}
          </button>
        )}
        <button
          type="button"
          className="ui-button ui-button--ghost ui-button--sm"
          onClick={onReset}
        >
          {t("Reset")}
        </button>
      </div>
    </header>
  );
}
