import { t } from "../../i18n.js";

import { createInertDocument } from "../../ui/inert-document.js";

export async function createMarkdownOutputPreview({ container, html, isCurrent }) {
  const article = await createInertDocument(html, isCurrent);
  if (!isCurrent()) throw new Error("preview_expired");
  const panel = document.createElement("section"); panel.className = "markdown-output-preview";
  const heading = document.createElement("h3"), notice = document.createElement("p"), details = document.createElement("details"), summary = document.createElement("summary");
  const editor = document.createElement("textarea"), select = document.createElement("button");
  editor.className = "ui-textarea"; editor.readOnly = true; editor.rows = 8; editor.spellcheck = false; editor.setAttribute("translate", "no");
  select.type = "button"; select.className = "ui-button ui-button--secondary";
  const loadHtml = () => { if (!editor.value) editor.value = html; };
  details.addEventListener("toggle", () => { if (details.open) loadHtml(); });
  select.addEventListener("click", () => { loadHtml(); editor.focus(); editor.select(); });
  const refresh = () => {
    heading.textContent = t("Document preview"); notice.textContent = t("Links and images stay inactive in this preview. Save the complete HTML separately.");
    summary.textContent = t("View complete HTML"); select.textContent = t("Select entire HTML"); editor.setAttribute("aria-label", t("Complete HTML document"));
  };
  refresh(); window.addEventListener("zicode:locale-changed", refresh);
  details.append(summary, select, editor); panel.append(heading, notice, article, details); container.replaceChildren(panel);
  return { destroy() { window.removeEventListener("zicode:locale-changed", refresh); panel.remove(); } };
}
