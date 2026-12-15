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
  return content;
}
