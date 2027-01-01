import { Action, Anchor, Button, useToast } from "../components/ui";
import { ChevronDown, Forward, Reply, ReplyAll } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import type { MailMessage } from "../../domain/campus";
import type { LetterReader } from "./letterReader";
import { Attachments } from "./Attachments";
import { campusError } from "../components/CampusPanel";
import { contact, headerList } from "./addresses";
import { fromMessage, type Box, type Draft, type Header } from "./draft";
import { displaySubject, quotedHistory, splitQuote } from "./quotes";
import { QuoteHistory } from "./QuoteHistory";

export const receivedTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

// 部分纯文本邮件夹有链接标签。只提取网址和文字，不渲染原始 HTML。
export function MessageText({ text }: Pick<MailMessage, "text">) {
  const links = /<a\s+href\s*=\s*(["'])(https?:\/\/[^\s<>"']+)\1\s*>([^<>]*)<\/a\s*>|https?:\/\/[^\s<>"'“”‘’，。；！？、【】（）]+/gi;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(links)) {
    const [part, , target, label] = match;
    const href = target ? target.replace(/&amp;/gi, "&") : part.replace(/[.,;:!?]+$/, "").replace(/[)\]]$/, last => {
      const open = last === ")" ? "(" : "[";
      return part.includes(open) ? last : "";
    });
    try {
      const url = new URL(href);
      if (url.username || url.password) continue;
    } catch { continue; }
    parts.push(text.slice(cursor, match.index),
      <Anchor key={match.index} href={href} target="_blank" rel="noopener noreferrer">{label?.trim() || href}</Anchor>);
    cursor = match.index + (target ? part.length : href.length);
  }
  return <div className="message-text" dir="auto">{parts}{text.slice(cursor)}</div>;
}

function LetterText({ text, outgoing }: { text: string; outgoing: boolean }) {
  const parts = splitQuote(text);
  // Keep received originals intact. For sent replies, reconstruct the quote
  // levels even if the server returned the plain-text part of our own HTML.
  if (!outgoing || !parts.quote) return <MessageText text={text} />;
  return <><MessageText text={parts.text} /><QuoteHistory history={quotedHistory(parts.quote)} /></>;
}

export function Recipients({ label, values }: { label: string; values: string[] }) {
  return <div className="message-recipients">
    <span>{label}</span>
    <div>{values.map((value, index) => {
      const { name, address } = contact(value);
      return <span key={index}>
        <bdi>{name}</bdi>{address && <bdi dir="ltr">{address}</bdi>}
      </span>;
    })}</div>
  </div>;
}

type Content = { status: "loading" } | { status: "ready"; body: MailMessage } | { status: "failed" };

export type ReadHandler = (mailboxId: string, message: Header) => void;

export function Message({ box, message, outgoing, reader, onRead, onToggle, write }: {
  box: Box; message: Header; outgoing: boolean; reader: LetterReader; onRead: ReadHandler; onToggle: (open: boolean) => void;
  write: (draft: Draft) => void;
}) {
  const mailboxId = box.id;
  const { begin } = useToast();
  const bodyId = useId();
  const [expanded, setExpanded] = useState(false);
  const [content, setContent] = useState<Content | null>(null);
  const { subject, from, receivedAt, unread, summary } = message;
  const sent = Date.parse(receivedAt);

  async function read() {
    setContent({ status: "loading" });
    const finish = begin("message:" + message.id, "正在读取邮件", false);
    try {
      const body = await reader.read(message, outgoing);
      setContent({ status: "ready", body });
      if (body.readSynced !== false) finish();
      if (!outgoing && body.readSynced) onRead(mailboxId, message);
      else if (body.readSynced === false) finish({ kind: "error", message: "未能同步已读状态" });
    } catch (cause) {
      setContent({ status: "failed" });
      finish({ kind: "error", message: campusError(cause, "暂时无法读取邮件正文。") });
    }
  }

  function toggle() {
    onToggle(!expanded);
    setExpanded(!expanded);
    if (!expanded && (!content || content.status === "failed" || (content.status === "ready" && content.body.readSynced === false))) {
      const cached = reader.peek(message, outgoing);
      if (cached) setContent({ status: "ready", body: cached });
      else void read();
    }
  }

  const body = content?.status === "ready" ? content.body : undefined;
  const to = body?.to ?? message.to;
  const cc = body?.cc ?? message.cc;
  const recipient = contact(to?.[0] || "收件人未知");
  const person = outgoing ? recipient : contact(from || "发件人未知");
  const primary = headerList([outgoing ? to?.[0] ?? "" : from]);
  const addresses = primary.length || outgoing ? primary : headerList(message.replyTo ?? []);
  const remark = addresses.length === 1 && box.contactBook?.names[addresses[0]!.toLowerCase()];
  const multiple = !!to && to.length > 1;
  const addressedToMe = (recipient.address || recipient.name).toLowerCase() === box.address.toLowerCase();
  const showTo = !!to?.length && (multiple || (!outgoing && !addressedToMe));

  return <li className={unread ? "message-item is-unread" : "message-item"} data-open={expanded || undefined}>
    <Action className="message-row" aria-expanded={expanded}
      aria-controls={expanded ? bodyId : undefined} onClick={toggle}>
      <span className="message-state" role="img" aria-label={unread ? "未读" : "已读"} />
      <span className="message-from" title={person.address || (remark ? person.name : undefined)}>
        <bdi>{!expanded && remark ? remark : person.name}</bdi>
        {outgoing && multiple ? <span>等 {to.length} 人</span>
          : expanded && person.address && <bdi className="message-address" dir="ltr">{person.address}</bdi>}
      </span>
      <span className="message-subject" dir="auto">{displaySubject(subject) || "无主题"}</span>
      <time dateTime={receivedAt}>{Number.isFinite(sent) ? receivedTime.format(sent) : "时间未知"}</time>
      <ChevronDown size={16} aria-hidden="true" />
    </Action>
    {expanded && showTo && <Recipients label="收件人" values={to} />}
    {expanded && !!cc?.length && <Recipients label="抄送" values={cc} />}
    {expanded && <article id={bodyId} className="message-body" aria-label="邮件正文">
      {content?.status === "loading" && <div className="message-hint" role="status">正在读取全文…</div>}
      {content?.status === "failed" && <>
        <Button onClick={() => void read()}>重试</Button>
        {summary && <div className="message-preview"><strong>邮件摘要</strong>{summary}</div>}
      </>}
      {body?.readSynced === false && <div className="message-failure">
        <Button onClick={() => void read()}>重新同步已读状态</Button>
      </div>}
      {body && <>
        {body.text.trim() ? <LetterText text={body.text} outgoing={outgoing} /> : !body.attachmentCount &&
          <div className="message-hint" role="status">此邮件没有可显示的文字正文，可进入邮箱查看原件。</div>}
        <Attachments body={body} box={box} message={message} outgoing={outgoing} />
      </>}
    </article>}
    {expanded && body &&
      <MailActions box={box} message={message} body={body} outgoing={outgoing} write={write} />}
  </li>;
}

function MailActions({ box, message, body, outgoing, write }: {
  box: Box; message: Header; body: MailMessage; outgoing: boolean; write: (draft: Draft) => void;
}) {
  const compose = (mode: "回复" | "全部回复" | "转发正文") => fromMessage(mode, box.address, message, body);
  const all = outgoing ? null : compose("全部回复");
  return <div className="message-actions">
    {!outgoing && <Button onClick={() => write(compose("回复"))}>
      <Reply size={15} aria-hidden="true" />回复
    </Button>}
    {all?.cc && <Button onClick={() => write(all)}><ReplyAll size={15} aria-hidden="true" />全部回复</Button>}
    <Button onClick={() => write(compose("转发正文"))}><Forward size={15} aria-hidden="true" />转发正文</Button>
  </div>;
}
