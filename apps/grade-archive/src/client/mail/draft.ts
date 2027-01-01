import type { Inbox, MailMessage, MailOverview, OutgoingMail } from "../../domain/campus";

export type Box = MailOverview["mailboxes"][number];
export type Header = Inbox["messages"][number];
export type Mode = "写信" | "回复" | "全部回复" | "转发正文";
export type Draft = {
  mode: Mode;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  text: string;
  files: File[];
  replyToId?: string;
  replyStart?: number;
  uncertain?: boolean;
};

export function emptyDraft(): Draft {
  return { mode: "写信", to: "", cc: "", bcc: "", subject: "", text: "", files: [] };
}

const addr = /^[A-Za-z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
function valid(value: string) {
  if (!addr.test(value) || value.length > 254) return false;
  const [user = "", domain = ""] = value.split("@");
  return user.length <= 64 && !user.startsWith(".") && !user.endsWith(".") && !user.includes("..")
    && domain.split(".").every(label => label.length <= 63 && !label.startsWith("-") && !label.endsWith("-"));
}

// Only split a single unambiguous display name and address. Reply routing
// still uses the original headers, including Reply-To.
export function contact(value: string) {
  const raw = value.trim();
  const parts = /^([^<>]*)<([^<>@\s]+@[^<>@\s]+)>$/.exec(raw);
  if (!parts) return { name: raw, address: "" };
  const [, label = "", address = ""] = parts;
  const name = label.trim().replace(/^"(.+)"$/, "$1");
  return name && name !== address ? { name, address } : { name: address, address: "" };
}

// A quoted display name may contain commas or even another address.
// Only the address inside brackets or an entire bare address is trusted.
export function headerList(values: string[], seen = new Set<string>()) {
  const result: string[] = [];
  for (const value of values) {
    if (/[\r\n\0]/.test(value)) continue;
    for (const token of value.match(/(?:[^,;，；"]|"(?:[^"\\]|\\.)*")+/g) ?? []) {
      const email = (token.match(/<([^<>]+)>\s*$/)?.[1] ?? token).trim();
      const key = email.toLowerCase();
      if (!valid(email) || seen.has(key)) continue;
      seen.add(key);
      result.push(email);
    }
  }
  return result;
}

export function fromMessage(mode: Exclude<Mode, "写信">, sender: string, item: Header, body: MailMessage, quote = true): Draft {
  const forward = mode === "转发正文";
  const seen = new Set([sender.toLowerCase()]);
  const to = forward ? [] : headerList(body.replyTo ?? item.replyTo ?? [item.from], seen);
  const cc = mode === "全部回复" ? headerList([...(body.to ?? item.to ?? []), ...(body.cc ?? item.cc ?? [])], seen) : [];
  const subject = item.subject.replace(/[\n\r\0]+/g, " ").trim();
  const prefix = forward ? (/^(?:fw|fwd|转发)\s*[:：]/i.test(subject) ? "" : "Fwd: ")
    : (/^(?:re|回复|答复)\s*[:：]/i.test(subject) ? "" : "Re: ");
  const text = quote ? "\n\n" + [item.from, body.text].join("\n").split("\n").map(line => "> " + line).join("\n") : "";
  return {
    ...emptyDraft(), mode, to: to.join(", "), cc: cc.join(", "), subject: prefix + subject, text,
    ...(forward ? {} : { replyToId: item.id, ...(item.pageStart && { replyStart: item.pageStart }) }),
  };
}

export function checkFiles(files: File[]) {
  if (files.length > 10) throw new Error("一次最多添加 10 个附件");
  if (files.some(file => !file.size)) throw new Error("不能发送空文件");
  if (files.reduce((sum, file) => sum + file.size, 0) > 10 * 1024 * 1024) throw new Error("附件总大小不能超过 10 MB");
}

function readFile(file: File) {
  return new Promise<{ name: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    const failed = () => reject(new Error("附件读取失败，请重新选择"));
    reader.onerror = reader.onabort = failed;
    reader.onload = () => {
      const data = String(reader.result).split(",")[1];
      if (!data) return failed();
      resolve({ name: file.name, data });
    };
    reader.readAsDataURL(file);
  });
}

export async function prepareMail(box: Box, draft: Draft): Promise<OutgoingMail> {
  const seen = new Set<string>();
  function list(field: string) {
    const entries = field.split(/[,;，；\s]+/).filter(Boolean);
    for (const email of entries) {
      if (!valid(email)) throw new Error("请检查收件地址");
      if (seen.has(email.toLowerCase())) throw new Error("收件地址重复");
      seen.add(email.toLowerCase());
    }
    return entries;
  }
  const to = list(draft.to), cc = list(draft.cc), bcc = list(draft.bcc);
  if (!to.length) throw new Error("请填写收件人");
  if (seen.size > 50) throw new Error("一次最多发送给 50 个地址");
  if ([...draft.subject].length > 200) throw new Error("主题最多 200 字");
  if (!draft.text.trim() && !draft.files.length) throw new Error("请填写正文或添加附件");
  if (new TextEncoder().encode(draft.text).length > 512 * 1024) throw new Error("正文过长，请缩短或改为附件");
  checkFiles(draft.files);
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), v => v.toString(16).padStart(2, "0")).join("");
  return {
    mailboxId: box.id, sender: box.address, requestId, to, cc, bcc,
    subject: draft.subject.trim(), text: draft.text, ...(draft.replyToId ? { replyToId: draft.replyToId } : {}),
    ...(draft.replyToId && draft.replyStart && { replyStart: draft.replyStart }),
    attachments: await Promise.all(draft.files.map(readFile)),
  };
}
