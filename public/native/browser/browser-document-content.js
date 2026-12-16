import { t } from "../../i18n.js";
import { createInertDocument } from "../../ui/inert-document.js";
import { renderMarkdown } from "../../ui/markdown.js";

export async function createBrowserDocumentContent(kind, source, isCurrent) {
  if (kind === "markdown") {
    return createInertDocument(renderMarkdown(source), isCurrent);
  }
  if (kind !== "html" && kind !== "text") throw new Error("unsupported_document_preview");
  const content = document.createElement("pre");
  content.setAttribute("translate", "no");
  content.textContent = source;
  if (kind === "text") return content;

  const preview = await createInertDocument(source, isCurrent);
  const details = document.createElement("details");
  details.className = "browser-html-source";
  const label = document.createElement("summary");
  label.textContent = t("Local HTML source");
  details.append(label, content);
  const result = document.createElement("div");
  result.append(preview, details);
  return result;
}
