import { load } from "cheerio";
import { z } from "zod";
import type { MailMessage } from "../../../src/domain/campus.js";
import { AppError } from "../../../src/domain/errors.js";

const part = (mime: string) => z.object({
  id: z.number().int().nonnegative(),
  contentType: z.literal(mime),
}).nullish();

const structure = z.object({
  code: z.literal("S_OK"),
  var: z.object({
    text: part("text/plain"),
    html: part("text/html"),
    attachments: z.array(z.unknown()).optional(),
  }),
});

function notReadable() {
  return new AppError("CAMPUS_UNAVAILABLE", "暂时无法读取完整正文，请重试或进入邮箱查看。");
}

// Convert rich mail to text on the server. No sender-supplied document, image or script reaches the page.
export function htmlToText(html: string) {
  const $ = load(html);
  $("head,script,style,noscript,template,iframe,object,embed,svg,form,[hidden],link").remove();
  $("[style]").each((_, el) => {
    if (/(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test($(el).attr("style") ?? "")) $(el).remove();
  });
  $("img").each((_, el) => { $(el).replaceWith($("<span>").text($(el).attr("alt") ?? "")); });
  $("a[href]").each((_, el) => {
    const link = $(el);
    const href = link.attr("href")?.trim() ?? "";
    if (!/^https?:\/\//i.test(href) || !URL.canParse(href)) return;
    const url = new URL(href);
    if (url.username || url.password || url.searchParams.has("sid") || link.text().trim() === href) return;
    link.after($("<span>").text(" " + href + " "));
  });
  $("br").replaceWith("\n");
  $("li").prepend("• ");
  $("td,th").after("\t");
  $("p,blockquote,h1,h2,h3,h4,h5,h6,pre").before("\n").after("\n\n");
  $("div,section,article,ul,ol,li,tr,table,hr").before("\n").after("\n");
  return $("body").text().replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export async function readMessage(login: URL, id: string, transport: typeof fetch, unread = false): Promise<MailMessage> {
  const api = new URL("/coremail/s/json", login.origin);
  api.search = login.search;
  api.searchParams.set("func", "mbox:readMessage");
  const signal = AbortSignal.timeout(16_000);
  const referer = login.origin + "/coremail/";
  const request = async (url: URL, init: RequestInit = {}) => {
    const response = await transport(url, { ...init, redirect: "error", signal }).catch(() => { throw notReadable(); });
    if (response.status !== 200) throw notReadable();
    return response;
  };
  const metadata = (markRead: boolean) => request(api, {
    method: "POST",
    headers: { "content-type": "application/json;charset=UTF-8", origin: login.origin, referer },
    body: JSON.stringify({ id, markRead }),
  });
  const result = structure.safeParse(await (await metadata(false)).json().catch(() => null));
  if (!result.success) throw notReadable();
  // Only acknowledge an unread message once we have its full body.
  async function finish(text: string): Promise<MailMessage> {
    if (!unread) return { text };
    try {
      const result = await (await metadata(true)).json();
      return { text, readSynced: z.object({ code: z.literal("S_OK") }).safeParse(result).success };
    } catch {
      return { text, readSynced: false };
    }
  }
  const parts = result.data.var;
  if (!parts.text && !parts.html) {
    if (parts.attachments?.length) return finish("这封邮件只有附件，请进入邮箱查看。");
    throw notReadable();
  }

  for (const item of [parts.text, parts.html]) {
    if (!item) continue;
    const data = new URL(api);
    data.searchParams.set("func", "mbox:getMessageData");
    data.searchParams.set("mid", id);
    data.searchParams.set("part", String(item.id));
    const response = await request(data, { headers: { referer } });
    const type = response.headers.get("content-type") ?? "";
    if (type.split(";")[0]?.trim().toLowerCase() !== item.contentType) throw notReadable();
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ?? "utf-8";
    const source = new TextDecoder(charset).decode(await response.arrayBuffer());
    const text = item.contentType === "text/html" ? htmlToText(source) : source.replace(/\r\n?/g, "\n");
    if (text.trim()) return finish(text);
  }
  return finish("");
}
