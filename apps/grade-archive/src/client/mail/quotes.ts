import type { ReplyQuote } from "../../domain/campus";
import { contact, headerList, validAddress } from "./addresses";

const prefixes = /^(?:(?:re|回复|答复|回覆)(?:\[\d+\]|\(\d+\))?\s*[:：]\s*)+/i;

export function stripReplyPrefixes(subject: string) {
  return subject.trim().replace(prefixes, "");
}

// Keep a single "回复：" or "Re:" and collapse only repeated leading prefixes.
export function displaySubject(subject: string) {
  return subject.trim().replace(prefixes, match => /[:：].+[:：]/.test(match) ? "Re: " : match);
}

export function replySubject(subject: string) {
  const title = displaySubject(subject);
  return prefixes.test(title) ? title : ("Re: " + title).trimEnd();
}

export function author(from: string) {
  const { name, address } = contact(from.replace(/[\r\n\t]/g, " "));
  return address ? name + " <" + address + ">" : name;
}

export function withoutSenderSignature(text: string, from: string) {
  const end = text.trimEnd();
  const start = end.lastIndexOf("\n") + 1;
  if (!start) return text;
  const lastLine = end.slice(start).trim().toLowerCase();
  const senders = headerList([from]);
  if (senders.length !== 1 || senders[0]!.toLowerCase() !== lastLine) return text;
  return end.slice(0, start).trimEnd() || text;
}

const localTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "numeric", day: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function receivedTime(iso: string) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const parts = Object.fromEntries(localTime.formatToParts(time).map(part => [part.type, part.value]));
  return parts.year + "年" + parts.month + "月" + parts.day + "日 " + parts.hour + ":" + parts.minute;
}

function attribution(from: string, when = "") {
  const who = author(from);
  return who ? (when ? when + "，" : "") + who + " 写道：" : "原始邮件";
}

const stamp = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?\s+(\d{1,2})[:：](\d{2})(?::\d{2})?/;
function readableDate(value: string) {
  const match = stamp.exec(value);
  return match ? match[1] + "年" + Number(match[2]) + "月" + Number(match[3]) + "日 " +
    match[4]!.padStart(2, "0") + ":" + match[5] : value;
}

type Marker = { start: number; body: number; from: string; label: string };
const divider = /^(?:[-_]{5,}|-{2,}(?:原始邮件|原邮件|OriginalMessage)-{2,})$/i;

// HTML mail often turns tables into separate lines with extra empty rows.
// Keep source line offsets so detection does not change the original message.
function marker(lines: string[]): Marker | undefined {
  const rows = lines.flatMap((line, index) => {
    const value = line.replace(/[\u200b\u200e\u200f\u2060]/g, "").trim();
    return value ? [{ index, value }] : [];
  });
  for (let i = 0; i + 1 < rows.length; i++) {
    const { index, value } = rows[i]!;
    if (value.startsWith(">") || value.length > 2048) continue;
    const date = stamp.exec(value);
    if (date) {
      const wrote = /^[，,]\s*(.+?)\s*写道\s*[:：]$/.exec(value.slice(date[0].length).trim());
      if (wrote) {
        const from = wrote[1]!;
        return { start: index, body: index + 1, from, label: attribution(from, readableDate(date[0])) };
      }
    }
    // These two headings also occur in the plain-text alternative of
    // previously sent replies that lacked a date or a usable sender.
    if (value === "原始邮件") {
      return { start: index, body: index + 1, from: "", label: value };
    }
    if (value.endsWith("写道：") && value.includes("@")) {
      const from = value.slice(0, -3).trim();
      if (validAddress(from) || /^([^<>]*)<[^<>@\s]+@[^<>@\s]+>$/.test(from)) {
        return { start: index, body: index + 1, from, label: attribution(from) };
      }
    }
    if (/^On .+ wrote:$/i.test(value) && /@|\d{4}/.test(value)) {
      return { start: index, body: index + 1, from: "", label: value };
    }
    const sender = /^(?:发\s*件\s*人|From)\s*[:：]\s*(.+)/i.exec(value);
    if (!sender || i + 4 >= rows.length) continue;
    const dateRow = rows[i + 1]!.value;
    if (dateRow.length > 256 || !/\d{1,2}[:：]\d{2}/.test(dateRow)) continue;
    const when = /^(?:发送时间|发送日期|日期|Sent|Date)\s*[:：]\s*(.+)$/i.exec(dateRow);
    if (!when || !/^(?:收件人|To)\s*[:：]\s*\S/i.test(rows[i + 2]!.value)) continue;
    const subject = /^(?:抄送|Cc)\s*[:：]/i.test(rows[i + 3]!.value) ? i + 4 : i + 3;
    if (subject + 1 >= rows.length || !/^(?:主\s*题|Subject)\s*[:：]\s*\S/i.test(rows[subject]!.value)) continue;
    const prev = rows[i - 1];
    const start = prev && divider.test(prev.value.replace(/\s/g, "")) ? prev.index : index;
    const from = sender[1]!;
    return { start, body: rows[subject]!.index + 1, from, label: attribution(from, readableDate(when[1]!)) };
  }
}

// Only fold an identifiable tail. Keep inline answers and comparisons such as "> 30".
export function splitQuote(text: string, nested = false) {
  const lines = text.split("\n");
  const header = marker(lines);
  if (header && lines.slice(0, header.start).some(line => line.trim())) {
    return { text: lines.slice(0, header.start).join("\n").trimEnd(), quote: lines.slice(header.start).join("\n") };
  }
  let start = lines.length;
  while (start && (!lines[start - 1]!.trim() || /^\s*>/.test(lines[start - 1]!))) start--;
  if (start === 0 || start === lines.length) return { text, quote: "" };
  const quote = lines.slice(start).join("\n").trim();
  if (!quote || (!quote.includes("\n") && !/^>\s*[^>]*@/.test(quote) && !(nested && /^>\s*[^\d\s=]/.test(quote)))) return { text, quote: "" };
  return { text: lines.slice(0, start).join("\n").trimEnd(), quote };
}

function unprefix(lines: string[]) {
  return lines.every(line => !line.trim() || /^\s*>/.test(line))
    ? lines.map(line => line.replace(/^\s*> ?/, "")) : lines;
}

// The chain comes solely from the selected message. Never pull in another
// message merely because it happens to have the same subject or contact.
export function quotedHistory(source: string, limit = 32): ReplyQuote[] {
  const history: ReplyQuote[] = [];
  let rest = source;
  while (rest.trim() && history.length < limit) {
    let lines = unprefix(rest.trim().split("\n"));
    const head = marker(lines);
    let from = "";
    let label = "原始邮件";
    if (head && !lines.slice(0, head.start).some(line => line.trim())) {
      from = head.from;
      label = head.label;
      lines = unprefix(lines.slice(head.body));
    } else if (lines.length > 1 && (validAddress(lines[0]!.trim()) || /<[^<>@\s]+@[^<>@\s]+>$/.test(lines[0]!.trim()))) {
      from = lines.shift()!;
      label = attribution(from);
    }
    const raw = lines.join("\n").replace(/^\s*\n/, "");
    // At the depth limit retain the remaining source rather than dropping it.
    const layer = history.length + 1 === limit ? { text: raw, quote: "" } : splitQuote(raw, true);
    history.push({ attribution: label, text: withoutSenderSignature(layer.text, from) });
    rest = layer.quote;
  }
  return history;
}

export function replyHistory(from: string, receivedAt: string, source: string): ReplyQuote[] {
  if (!source.trim()) return [];
  const { text, quote } = splitQuote(source);
  return [
    { attribution: attribution(from, receivedTime(receivedAt)), text: withoutSenderSignature(text, from) },
    ...quotedHistory(quote, 31),
  ];
}

// The example mailbox reads the same plain-text form as a delivered HTML reply.
export function quotedPlainText(text: string, history: ReplyQuote[] = []) {
  return [text, ...history.flatMap(entry => [entry.attribution, entry.text])].join("\n");
}
