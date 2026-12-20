import { createBrowserDocumentContent } from "./browser-document-content.js";

const formats = new Map([
  ["pdf", "pdf"], ["html", "html"], ["htm", "html"], ["markdown", "markdown"], ["md", "markdown"], ["txt", "text"],
]);
const maxTextBytes = 1024 * 1024;
const maxPdfBytes = 64 * 1024 * 1024;

export function bindBrowserDocumentDrop(root, receive) {
  const isFileDrag = event => Array.from(event.dataTransfer?.types ?? []).includes("Files");
  root.addEventListener("dragover", event => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    root.setAttribute("data-document-drag", "");
  });
  root.addEventListener("dragleave", event => {
    if (!root.contains(event.relatedTarget)) root.removeAttribute("data-document-drag");
  });
  root.addEventListener("drop", event => {
    root.removeAttribute("data-document-drag");
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer.items?.length) {
      const files = [];
      let hadDirectory = false;
      let unreadable = 0;
      for (const item of event.dataTransfer.items) {
        if (item.kind !== "file") continue;
        try {
          if (item.webkitGetAsEntry?.()?.isDirectory) {
            hadDirectory = true;
            continue;
          }
          const file = item.getAsFile();
          if (file) files.push(file);
          else unreadable++;
        } catch {
          // Explorer entries can become unavailable before the drop completes.
          unreadable++;
        }
      }
      receive(files, hadDirectory, unreadable);
    } else receive(Array.from(event.dataTransfer.files), false);
  });
}

export async function openDroppedBrowserDocuments(files, { current, addDocument, addPdf }) {
  const failed = [];
  for (const file of files) {
    if (!current()) break;
    const separator = file.name.lastIndexOf(".");
    const kind = separator > 0 && formats.get(file.name.slice(separator + 1).toLowerCase());
    try {
      if (!kind || file.size > (kind === "pdf" ? maxPdfBytes : maxTextBytes)) {
        failed.push(file.name);
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!current()) break;
      if (kind === "pdf") {
        const name = new TextEncoder().encode(file.name);
        if (name.length > 1024 || bytes.length > maxPdfBytes) throw new Error("invalid_pdf_size");
        const payload = new Uint8Array(2 + name.length + bytes.length);
        new DataView(payload.buffer).setUint16(0, name.length, true);
        payload.set(name, 2);
        payload.set(bytes, 2 + name.length);
        await addPdf(file.name, payload);
      } else {
        if (bytes.length > maxTextBytes) throw new Error("document_too_large");
        const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
          : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
        const source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        const content = await createBrowserDocumentContent(kind, source, current);
        if (!current()) break;
        const panel = document.createElement("div");
        panel.className = "browser-local-document";
        panel.append(content);
        await addDocument(file.name, panel);
      }
    } catch {
      if (current()) failed.push(file.name);
    }
  }
  return failed;
}
