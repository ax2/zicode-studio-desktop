import type { Draft } from "./index";

const mention = /附件|附上|随信附|隨信附|附檔|附档|见附图|見附圖|\b(?:attach(?:ed|ing|ments?)?|enclosed|enclosures?)\b/i;
const inheritedSubject = /^(?:re|fw|fwd|回复|回覆|答复|转发|轉寄)\s*[:：]/i;
const historySeparator = /^(?:[-_]{2,}\s*(?:original message|forwarded message|原始邮件|原始郵件|转发邮件|轉寄郵件)\s*[-_]{2,}|begin forwarded message:|以下是转发的邮件[:：])$/i;
const attribution = /^(?:on .+ wrote|.+(?:写道|寫道))[:：]$/i;
const quoted = /^[>＞]/;

// Plain text only. Keep replies between quoted lines, but stop at an unmarked history block.
export function needsAttachmentReminder({ subject, body, attachments }: Pick<Draft, "subject" | "body" | "attachments">) {
  if (attachments?.length) return false;
  if (!inheritedSubject.test(subject.trimStart()) && mention.test(subject)) return true;
  const lines = body.split(/\r\n?|\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (quoted.test(line)) continue;
    if (historySeparator.test(line)) break;
    if (attribution.test(line)) {
      let next = index + 1;
      while (next < lines.length && !lines[next].trim()) next++;
      if (next === lines.length || !quoted.test(lines[next].trimStart())) break;
      continue;
    }
    if (/^(?:from|发件人|寄件者)[:：]/i.test(line) &&
      /^(?:sent|date|发送时间|日期|寄件日期)[:：]/i.test(lines[index + 1]?.trimStart() ?? "")) break;
    if (mention.test(line)) return true;
  }
  return false;
}
