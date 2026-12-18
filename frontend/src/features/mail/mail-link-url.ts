export function mailLinkUrl(value: string): URL | undefined {
  const candidate = value.trim();
  const authority = /^https?:\/\/([^/?#]+)/i.exec(candidate)?.[1];
  if (!authority || authority.includes("@") || candidate.length > 4096 ||
      /[\\\s\p{Cc}\p{Cf}]/u.test(candidate)) return;
  try {
    const url = new URL(candidate);
    if (url.hostname && !url.username && !url.password && url.href.length <= 4096) return url;
  } catch { /* Invalid absolute URL. */ }
}

export function mailLinkLabelDiffers(label: string, destination: URL): boolean {
  const visible = label.trim();
  if (/^https?:/i.test(visible)) return mailLinkUrl(visible)?.href !== destination.href;
  if (mailTextLinks(visible).some(link => link.url?.href !== destination.href)) return true;
  if (!/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+\.?(?::\d+)?(?:[/?#]\S*)?$/u.test(visible)) return false;
  const displayed = mailLinkUrl(`https://${visible}`);
  return visible.includes("/") || visible.includes("?") || visible.includes("#")
    ? displayed?.href !== destination.href
    : displayed?.host !== destination.host;
}

export function mailTextLinks(text: string) {
  return Array.from(text.matchAll(/(?<![\w+._:/-])https?:\/\/[^\s<>"'“”‘’。，！？；、]+/giu), match => {
    let label = match[0].replace(/[.,!?;:]+$/, "");
    for (const [open, close] of [["(", ")"], ["[", "]"]]) {
      if (!label.endsWith(close)) continue;
      const extra = label.split(close).length - label.split(open).length;
      for (let index = 0; index < extra && label.endsWith(close); index++) label = label.slice(0, -1);
    }
    return { start: match.index, label, url: mailLinkUrl(label) };
  });
}
