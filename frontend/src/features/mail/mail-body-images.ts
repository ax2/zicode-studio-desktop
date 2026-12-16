import { createContext, useContext, useEffect, useState } from "react";
import type { Invoke } from "./index";

export type InlineMailImage = { cid: string; src: string };

export function needsInlineImages(body: { html?: string | null; inlineImages?: InlineMailImage[] }): boolean {
  return body.inlineImages === undefined && Boolean(body.html && /cid:/i.test(body.html));
}
export type MailImagePolicy = { accounts: readonly { id: string; remoteImages?: boolean }[]; invoke: Invoke };

export const MailImageContext = createContext<MailImagePolicy | null>(null);
export const maxRemoteImages = 4;

export function allowedImageData(value: string | undefined): string | undefined {
  // Only local raster data reaches img.src. Disallow SVG, external URLs and sender attributes.
  if (!value || value.length > 704_000) return undefined;
  const match = /^data:image\/(png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (!match || match[2].length % 4 !== 0) return undefined;
  try {
    const header = atob(match[2].slice(0, 16));
    const valid = ({
      png: header.startsWith("\x89PNG\r\n\x1a\n"),
      jpeg: header.startsWith("\xff\xd8\xff"),
      gif: header.startsWith("GIF87a") || header.startsWith("GIF89a"),
      webp: header.startsWith("RIFF") && header.slice(8, 12) === "WEBP",
    })[match[1].toLowerCase()];
    return valid ? value : undefined;
  } catch { return undefined; }
}

export function remoteImageUrl(source: string): string | undefined {
  if (source.length > 2048) return undefined;
  try {
    const url = new URL(source.startsWith("//") ? `https:${source}` : source);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return undefined;
    url.hash = "";
    return url.href;
  } catch { return undefined; }
}

export function inlineImageId(source: string): string | undefined {
  if (!/^cid:/i.test(source) || source.length > 1024) return undefined;
  try { return decodeURIComponent(source.slice(4)).toLowerCase(); }
  catch { return undefined; }
}

export function useRemoteMailImages(account: string | undefined, html: string | null | undefined, urls: string[]) {
  const policy = useContext(MailImageContext);
  const invoke = policy?.invoke;
  const allowed = Boolean(account && policy?.accounts.some(row => row.id === account && row.remoteImages === true));
  const [images, setImages] = useState<{ account: string; html: string | null | undefined; sources: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!allowed || !invoke || !account || !urls.length || !navigator.onLine) return;
    let current = true;
    void invoke<{ url: string; src: string }[]>({ kind: "fetchRemoteImages", account, urls }).then(rows => {
      if (!current || !Array.isArray(rows)) return;
      const sources = new Map<string, string>();
      for (const row of rows) {
        const image = allowedImageData(row.src);
        if (image && urls.includes(row.url)) sources.set(row.url, image);
      }
      setImages({ account, html, sources });
    }).catch(() => { /* Missing images retain their alternative text. */ });
    return () => { current = false; };
  }, [account, allowed, html, invoke, urls]);
  return allowed && images?.account === account && images?.html === html ? images?.sources : undefined;
}
