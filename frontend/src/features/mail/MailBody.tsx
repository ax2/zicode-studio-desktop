import { createElement, useMemo, type ReactNode } from "react";
import { t } from "../../shared/i18n";
import { allowedImageData, type InlineMailImage, inlineImageId, maxRemoteImages, remoteImageUrl, useRemoteMailImages } from "./mail-body-images";

const formatting = new Set("p div span br hr b strong i em u s small sub sup h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code table thead tbody tfoot tr th td".split(" "));
const skip = new Set("script style template head title noscript iframe object embed form input button select textarea audio video source link meta base".split(" "));
const remoteImageExclusions = [...skip, "svg", "math"].join(",");

function formatBody(template: HTMLTemplateElement, inline: InlineMailImage[], remote: Map<string, string> | undefined): ReactNode {
  const local = new Map(inline.map(image => [image.cid.toLowerCase(), image.src]));
  let images = 0;
  let remaining = 20000;
  let readable = false;
  function children(parent: ParentNode, depth: number): ReactNode[] {
    const result: ReactNode[] = [];
    for (let node = parent.firstChild; node; node = node.nextSibling) {
      if (--remaining < 0 || depth > 64) throw new RangeError("mail_body_too_complex");
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node.textContent ?? "";
        if (text.trim()) readable = true;
        result.push(text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const element = node as Element;
      const tag = element.localName;
      if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" || skip.has(tag)) continue;
      if (tag === "img") {
        const alt = element.getAttribute("alt") ?? "";
        const source = element.getAttribute("src")?.trim() ?? "";
        const cid = inlineImageId(source);
        const url = remoteImageUrl(source);
        const src = images < 8 && allowedImageData(cid ? local.get(cid) : url ? remote?.get(url) : source);
        if (src) {
          images++;
          readable = true;
          result.push(<img key={result.length} src={src} alt={alt} loading="lazy" />);
        } else {
          if (alt.trim()) readable = true;
          result.push(alt || t("Image blocked"));
        }
      } else if (tag === "br" || tag === "hr") {
        result.push(createElement(tag, { key: result.length }));
      } else {
        const content = children(element, depth + 1);
        if (formatting.has(tag)) result.push(createElement(tag, { key: result.length }, content));
        else result.push(content);
      }
    }
    return result;
  }
  try {
    const content = children(template.content, 0);
    return readable ? content : null;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

const noInlineImages: InlineMailImage[] = [];

export function MailBody({ text, html, inlineImages = noInlineImages, account }: {
  text: string | null; html?: string | null; inlineImages?: InlineMailImage[]; account?: string;
}) {
  const template = useMemo(() => {
    if (!html) return null;
    // Sender markup stays in an inert document. Render a small set of new elements.
    const documentTemplate = document.createElement("template");
    documentTemplate.innerHTML = html;
    return documentTemplate;
  }, [html]);
  const remoteUrls = useMemo(() => {
    const urls = new Set<string>();
    for (const element of template?.content.querySelectorAll("img[src]") ?? []) {
      if (element.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
          element.closest(remoteImageExclusions)) continue;
      const url = remoteImageUrl(element.getAttribute("src")?.trim() ?? "");
      if (url) urls.add(url);
      if (urls.size === maxRemoteImages) break;
    }
    return [...urls];
  }, [template]);
  const remote = useRemoteMailImages(account, html, remoteUrls);
  const formatted = useMemo(() => template ? formatBody(template, inlineImages, remote) : null, [template, inlineImages, remote]);
  if (formatted) return <div className="mail-read-body" translate="no">{formatted}</div>;
  if (text === null) return <p>{t("This email has no plain-text body. Remote content is not loaded.")}</p>;
  return <pre className="mail-read-body" translate="no">{text || t("Empty message")}</pre>;
}
