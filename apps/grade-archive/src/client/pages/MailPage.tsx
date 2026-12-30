import { Action, Anchor, Button, IconTile, SegmentedControl, useToast } from "../components/ui";
import { ChevronDown, ExternalLink, Mail, MailOpen } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { withReadMessage } from "../../domain/campus";
import type { Inbox, MailMessage, MailOverview } from "../../domain/campus";
import { snapshots, getMailMessage, getMailOverview, openMailbox } from "../api";
import { CampusPanel, campusError } from "../components/CampusPanel";
import "../mail.css";

const receivedTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

// 部分纯文本邮件夹有链接标签。只提取网址和文字，不渲染原始 HTML。
function MessageText({ text }: Pick<MailMessage, "text">) {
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

type Content = { status: "loading" } | { status: "ready"; body: MailMessage } | { status: "failed" };

type ReadHandler = (mailboxId: string, id: string) => void;

function Message({ mailboxId, message, onRead, onToggle }: {
  mailboxId: string; message: Inbox["messages"][number]; onRead: ReadHandler; onToggle: (open: boolean) => void;
}) {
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
      const body = await getMailMessage(mailboxId, message.id);
      setContent({ status: "ready", body });
      if (body.readSynced !== false) finish();
      if (body.readSynced) onRead(mailboxId, message.id);
      else if (body.readSynced === false) finish({ kind: "error", message: "未能同步已读状态" });
    } catch (cause) {
      setContent({ status: "failed" });
      finish({ kind: "error", message: campusError(cause, "暂时无法读取邮件正文。") });
    }
  }

  function toggle() {
    onToggle(!expanded);
    setExpanded(!expanded);
    if (!expanded && (!content || content.status === "failed" || (content.status === "ready" && content.body.readSynced === false))) void read();
  }

  return <li className={unread ? "is-unread" : undefined}>
    <Action className="message-row" aria-expanded={expanded}
      aria-controls={expanded ? bodyId : undefined} onClick={toggle}>
      <span className="message-state" role="img" aria-label={unread ? "未读" : "已读"} />
      <span className="message-from">{from || "发件人未知"}</span>
      <span className="message-subject">{subject || "无主题"}</span>
      <time dateTime={receivedAt}>{Number.isFinite(sent) ? receivedTime.format(sent) : "时间未知"}</time>
      <ChevronDown size={15} aria-hidden="true" />
    </Action>
    {expanded && <article id={bodyId} className="message-body" aria-label="邮件正文">
      {content?.status === "loading" && <div className="message-hint" role="status">正在读取全文…</div>}
      {content?.status === "failed" && <>
        <Button onClick={() => void read()}>重试</Button>
        {summary && <div className="message-preview"><strong>邮件摘要</strong>{summary}</div>}
      </>}
      {content?.status === "ready" && content.body.readSynced === false && <div className="message-failure">
        <Button onClick={() => void read()}>重新同步已读状态</Button>
      </div>}
      {content?.status === "ready" && (content.body.text.trim()
        ? <MessageText text={content.body.text} />
        : <div className="message-hint" role="status">此邮件没有可显示的文字正文，可进入邮箱查看原件。</div>)}
    </article>}
  </li>;
}

function InboxList({ box, multiple, onRead }: { onRead: ReadHandler; box: MailOverview["mailboxes"][number]; multiple: boolean }) {
  const [unreadOnly, setUnreadOnly] = useState(false);
  const { inbox, notice, address } = box;
  const messages = inbox?.messages ?? [];
  const [reading, setReading] = useState(new Set<string>());
  const shown = messages.filter(message => !unreadOnly || message.unread || reading.has(message.id));
  function toggle(message: Inbox["messages"][number], open: boolean) {
    // Keep a newly read message visible until closed, even in the unread view.
    if (open && !message.unread) return;
    setReading(previous => {
      const next = new Set(previous);
      if (open) next.add(message.id);
      else next.delete(message.id);
      return next;
    });
  }
  return <section className="inbox" aria-label={`${address} 收件箱`}>
    <div className="inbox-heading">
      <div>
        <h4>{multiple ? address : "收件箱"}</h4>
        {inbox && <span>最近 {messages.length} 封 · 共 {inbox.total} 封</span>}
      </div>
      <SegmentedControl className="inbox-filter" aria-label="筛选最近来信">
        <Action aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>全部</Action>
        <Action aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>未读</Action>
      </SegmentedControl>
    </div>
    {shown.length ? (
      <ul>{shown.map(message =>
        <Message key={message.id} mailboxId={box.id} message={message} onRead={onRead} onToggle={open => toggle(message, open)} />)}</ul>
    ) : inbox?.total === 0 ? <p role="status">收件箱暂无邮件</p>
      : unreadOnly ? <p role="status">最近 {messages.length} 封中没有未读邮件</p>
      : !notice && <p role="status">暂时无法读取最近来信，请进入邮箱查看。</p>}
  </section>;
}

function Mailboxes({ data, onRead }: { data: MailOverview; onRead: ReadHandler }) {
  const [opening, setOpening] = useState<string | null>(null);
  const { begin, notify } = useToast();
  const Icon = data.unread ? Mail : MailOpen;

  async function enter(id: string) {
    const tab = window.open("", "_blank");
    if (!tab) {
      notify({ kind: "error", message: "浏览器已拦截新窗口，请允许此网站打开弹窗后重试。" });
      return;
    }
    tab.opener = null;
    setOpening(id);
    const finish = begin("mail-open", "正在打开邮箱", false);
    try {
      const target = new URL(await openMailbox(id), window.location.origin);
      if (target.origin !== window.location.origin || target.username || target.password) throw new Error();
      if (!tab.closed) tab.location.replace(target.href);
      finish();
    } catch (cause) {
      tab.close();
      finish({ kind: "error", message: campusError(cause, "无法打开邮箱，请刷新后重试。") });
    } finally {
      setOpening(null);
    }
  }

  return <>
    <div className="campus-summary">
      <div className="campus-metric">
        <IconTile icon={Icon} />
        <div>
          <span>未读邮件</span>
          <strong>{data.unread}<small>封</small></strong>
        </div>
      </div>
      <div className="campus-items">
        {data.mailboxes.length === 0 && <p>暂无绑定邮箱，请前往 MY 门户绑定。</p>}
        {data.mailboxes.map(box => (
          <div className="campus-item mailbox" key={box.id}>
            <div>
              <strong>{box.address}</strong>
              {data.mailboxes.length > 1 && <p>未读 {box.unread} 封</p>}
            </div>
            <Button variant="primary" onClick={() => void enter(box.id)} disabled={opening !== null}
              aria-label={data.mailboxes.length > 1 ? `进入邮箱 ${box.address}` : "进入邮箱"}>
              <ExternalLink size={15} aria-hidden="true" />{opening === box.id ? "正在打开" : "进入邮箱"}
            </Button>
          </div>
        ))}
      </div>
    </div>
    {data.mailboxes.map(box => <InboxList onRead={onRead} box={box} multiple={data.mailboxes.length > 1} key={box.id} />)}
  </>;
}

function reconcileMail(previous: MailOverview, incoming: MailOverview): MailOverview {
  let partial = false;
  const mailboxes = incoming.mailboxes.map(box => {
    if (box.inbox || !box.notice) return box;
    const inbox = previous.mailboxes.find(item => item.id === box.id && item.address === box.address)?.inbox;
    if (!inbox) return box;
    partial = true;
    return { ...box, inbox };
  });
  return partial ? { ...incoming, mailboxes } : incoming;
}

const mailIssue = (data: MailOverview) => data.mailboxes.find(box => box.notice)?.notice;

export function MailPage() {
  return (
    <CampusPanel source="Mail" issue={mailIssue} cache={snapshots.mail} reconcile={reconcileMail} title="我的邮箱" placeholder={<div className="campus-summary" aria-hidden="true">
      <div className="campus-metric"><IconTile icon={Mail} /><div><span>未读邮件</span><strong>—</strong></div></div>
      <div className="campus-items" />
    </div>} refreshLabel="刷新邮箱" load={getMailOverview}
      portal={{ href: "https://my.bjut.edu.cn/", label: "MY 门户" }}>
      {(data, update) => <Mailboxes data={data} onRead={(box, id) =>
        update(current => withReadMessage(current, box, id))} />}
    </CampusPanel>
  );
}
