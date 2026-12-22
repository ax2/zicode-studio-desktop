import { t } from "../studio-browser-sdk.js";

const textElement = (tag, text) => {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
};

export function showBrowserReader(page, onClose, position = {}, onOpenLink) {
  const dialog = document.createElement("dialog");
  dialog.className = "browser-reader-dialog ui-panel";
  dialog.setAttribute("aria-label", t("Reading mode"));
  const header = document.createElement("header");
  header.className = "browser-reader-header";
  const controls = document.createElement("div");
  const button = (label, text, action) => {
    const control = textElement("button", text);
    control.type = "button";
    control.className = "ui-button ui-button--secondary ui-button--sm";
    control.title = t(label);
    control.setAttribute("aria-label", control.title);
    control.addEventListener("click", action);
    return control;
  };
  let size = position.size ?? 1;
  let scrollTop = position.scrollTop ?? 0;
  const smaller = button("Smaller reading text", "A−", () => resize(-1));
  const larger = button("Larger reading text", "A+", () => resize(1));
  const close = button("Close", t("Close"), closeReader);
  const back = button("Back to reading position", "←", returnToReadingPosition);
  const positions = [];
  back.hidden = true;
  function paintSize() {
    dialog.dataset.readerSize = String(size);
    smaller.setAttribute("aria-disabled", String(size === 0));
    larger.setAttribute("aria-disabled", String(size === 3));
  }
  function resize(step) {
    const next = Math.max(0, Math.min(3, size + step));
    if (next === size) return;
    const anchor = scroll.scrollTop ? reflowReadingAnchor() : undefined;
    size = next;
    paintSize();
    restoreReadingAnchor(anchor);
    rememberReflowPosition();
  }
  function readingAnchor() {
    const viewportTop = scroll.getBoundingClientRect().top;
    for (const block of readingBlocks) {
      const { left, top, bottom, height } = block.getBoundingClientRect();
      if (bottom > viewportTop) return { block, viewportTop, offset: viewportTop - top, left, top, height };
    }
  }
  function reflowReadingAnchor() {
    const anchor = readingAnchor();
    if (!anchor) return;
    const { left, top, height } = anchor;
    // The text position survives line wrapping, including in long paragraphs and code blocks.
    const style = getComputedStyle(anchor.block);
    const x = left + parseFloat(style.borderLeftWidth || "0") + parseFloat(style.paddingLeft || "0") + 1;
    const y = Math.max(anchor.viewportTop + 1, top + Math.min(8, height / 2));
    let range;
    if (typeof document.caretPositionFromPoint === "function") {
      const caret = document.caretPositionFromPoint(x, y);
      if (caret) {
        range = document.createRange();
        range.setStart(caret.offsetNode, caret.offset);
      }
    } else {
      range = document.caretRangeFromPoint?.(x, y);
    }
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE || !anchor.block.contains(range.startContainer)) return anchor;
    const line = range.getBoundingClientRect();
    return line.height ? { ...anchor, range, lineOffset: line.top - anchor.viewportTop } : anchor;
  }
  function restoreReadingAnchor(anchor) {
    if (!anchor) return;
    const viewportTop = scroll.getBoundingClientRect().top;
    const line = anchor.range?.getBoundingClientRect();
    if (line?.height) {
      scroll.scrollTop += line.top - viewportTop - anchor.lineOffset;
      return;
    }
    const { top, height } = anchor.block.getBoundingClientRect();
    const offset = anchor.offset > 0 && anchor.height ? anchor.offset * height / anchor.height : anchor.offset;
    scroll.scrollTop += top + offset - viewportTop;
  }
  function storedReflowAnchor() {
    if (!reflowAnchor) return;
    const { block, offset, height, range, lineOffset } = reflowAnchor;
    let textOffset;
    if (range) {
      const prefix = document.createRange();
      prefix.selectNodeContents(block);
      prefix.setEnd(range.startContainer, range.startOffset);
      textOffset = prefix.toString().length;
    }
    return {
      index: readingBlocks.indexOf(block),
      text: block.textContent,
      offset,
      height,
      textOffset,
      lineOffset,
    };
  }
  function restoreSavedAnchor(saved) {
    if (!saved) return;
    const { index, text, offset, height, textOffset, lineOffset } = saved;
    const block = readingBlocks[index];
    if (!block || block.textContent !== text) return;
    let range;
    if (textOffset !== undefined) {
      const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
      let remaining = textOffset;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (remaining <= node.length) {
          range = document.createRange();
          range.setStart(node, remaining);
          break;
        }
        remaining -= node.length;
      }
    }
    return { block, offset, height, range, lineOffset };
  }
  paintSize();
  controls.append(back, smaller, larger, close);
  header.append(textElement("span", t("Reading mode")), controls);
  const scroll = document.createElement("div");
  scroll.className = "browser-reader-scroll";
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", t("Page content"));
  const article = document.createElement("article");
  const source = textElement("p", page.url);
  source.className = "browser-reader-source";
  article.append(textElement("h1", page.title || t("Page content")), source);
  const targets = new Map(), linkControls = [];
  const message = textElement("p", "");
  message.className = "browser-reader-link-status";
  message.setAttribute("role", "status");
  message.hidden = true;
  let openingLink = false;
  function snapshot(link) {
    rememberBeforeClose();
    return { scrollTop, size, width: observedWidth, anchor: storedReflowAnchor(), link };
  }
  function returnToReadingPosition() {
    const previous = positions.pop();
    if (!previous) return;
    scroll.scrollTop = previous.scrollTop;
    previous.control.focus({ preventScroll: true });
    rememberReflowPosition();
    back.hidden = !positions.length;
  }
  function localTarget(destination) {
    if (!destination.hash) return;
    const sourceUrl = new URL(page.url);
    const fragment = decodeURIComponent(destination.hash.slice(1));
    sourceUrl.hash = "";
    const targetUrl = new URL(destination.href);
    targetUrl.hash = "";
    if (sourceUrl.href === targetUrl.href) return targets.get(fragment);
  }
  async function openLink(control, destination, index) {
    if (openingLink) return;
    message.hidden = true;
    let target;
    try { target = localTarget(destination); } catch { /* Keep malformed fragments in normal browser navigation. */ }
    if (target) {
      positions.push({ scrollTop: scroll.scrollTop, control });
      back.hidden = false;
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      scroll.scrollTop += target.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      rememberReflowPosition();
      return;
    }
    openingLink = true;
    control.setAttribute("aria-disabled", "true");
    try {
      await onOpenLink(destination.href, snapshot(index));
    } catch {
      message.textContent = t("Could not open the article link.");
      message.hidden = false;
    } finally {
      openingLink = false;
      control.removeAttribute("aria-disabled");
    }
  }
  function renderBlock(tag, { text, links, fragment }) {
    const node = document.createElement(tag);
    if (typeof fragment === "string" && !targets.has(fragment)) targets.set(fragment, node);
    let offset = 0;
    for (const link of onOpenLink && Array.isArray(links) ? links : []) {
      const { start, end, url } = link;
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < offset || end <= start || end > text.length) continue;
      let destination;
      try { destination = new URL(url); } catch { continue; }
      if (!["http:", "https:"].includes(destination.protocol) || destination.username || destination.password) continue;
      node.append(document.createTextNode(text.slice(offset, start)));
      const control = textElement("button", text.slice(start, end));
      control.type = "button";
      control.className = "browser-reader-link";
      control.title = destination.href;
      const index = linkControls.push(control) - 1;
      control.addEventListener("click", () => void openLink(control, destination, index));
      node.append(control);
      offset = end;
    }
    node.append(document.createTextNode(text.slice(offset)));
    return node;
  }
  let list;
  for (const block of page.blocks) {
    const { kind } = block;
    if (kind === "ordered" || kind === "bullet") {
      const tag = kind === "ordered" ? "ol" : "ul";
      if (list?.localName !== tag) { list = document.createElement(tag); article.append(list); }
      list.append(renderBlock("li", block));
      continue;
    }
    list = null;
    const tag = { h1: "h2", h2: "h2", h3: "h3", h4: "h4", h5: "h5", h6: "h6", code: "pre", quote: "blockquote" }[kind] ?? "p";
    article.append(renderBlock(tag, block));
  }
  if (page.truncated) article.append(textElement("p", t("Page content was shortened")));
  const readingBlocks = Array.from(article.querySelectorAll(":scope > :not(ol, ul), :scope > :is(ol, ul) > li"));
  scroll.append(article);
  dialog.append(header, message, scroll);
  const rememberPosition = () => { scrollTop = scroll.scrollTop; };
  let observedWidth, reflowAnchor;
  function rememberReflowPosition() {
    rememberPosition();
    observedWidth = scroll.clientWidth;
    reflowAnchor = scrollTop ? reflowReadingAnchor() : undefined;
  }
  scroll.addEventListener("scroll", () => {
    // Keep the pre-reflow anchor even if the width change itself fires a scroll event.
    if (scroll.scrollTop !== scrollTop && scroll.clientWidth === observedWidth) rememberReflowPosition();
  });
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    const width = scroll.clientWidth;
    if (!width || width === observedWidth) return;
    observedWidth = width;
    restoreReadingAnchor(reflowAnchor);
    rememberPosition();
  }) : undefined;
  function rememberBeforeClose() {
    if (scroll.scrollTop !== scrollTop && scroll.clientWidth === observedWidth) rememberReflowPosition();
    else rememberPosition();
  }
  // Capture before native Escape closes the dialog and the scroll box no longer has layout.
  dialog.addEventListener("cancel", rememberBeforeClose);
  function finishClose() {
    if (!dialog.isConnected) return;
    observer?.disconnect();
    const anchor = storedReflowAnchor();
    dialog.remove();
    onClose({ scrollTop, size, width: observedWidth, anchor });
  }
  function closeReader() {
    if (dialog.open) {
      rememberBeforeClose();
      dialog.close();
    }
    // Close events can be deferred until after Browser has been reactivated.
    finishClose();
  }
  dialog.addEventListener("close", finishClose, { once: true });
  document.body.append(dialog);
  try { dialog.showModal(); }
  catch (error) { dialog.remove(); throw error; }
  scroll.focus({ preventScroll: true });
  scroll.scrollTop = scrollTop;
  reflowAnchor = restoreSavedAnchor(position.anchor);
  if (reflowAnchor) {
    observedWidth = scroll.clientWidth;
    if (observedWidth !== position.width) restoreReadingAnchor(reflowAnchor);
    rememberPosition();
  } else {
    rememberReflowPosition();
  }
  observer?.observe(scroll);
  linkControls[position.link]?.focus({ preventScroll: true });
  return { close: closeReader };
}
