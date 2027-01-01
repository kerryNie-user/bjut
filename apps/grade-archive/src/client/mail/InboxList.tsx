import { useEffect, useState } from "react";
import type { Inbox } from "../../domain/campus";
import { getSentMail } from "../api";
import { campusError } from "../components/CampusPanel";
import { Action, Button, SegmentedControl, useToast } from "../components/ui";
import type { Box, Draft, Header } from "./draft";
import { Message, type ReadHandler } from "./Message";

type Props = {
  box: Box;
  multiple: boolean;
  onRead: ReadHandler;
  write: (draft: Draft) => void;
  refresh: string;
  revision: number;
  review: number;
};

type Filter = "全部" | "未读" | "已发送";
type SentResult = { data: Inbox } | { error: string };

export function InboxList({ box, multiple, onRead, write, refresh, revision, review }: Props) {
  const [filter, setFilter] = useState<Filter>("全部");
  const [reading, setReading] = useState(new Set<string>());
  const [sent, setSent] = useState<SentResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { begin } = useToast();
  const outgoing = filter === "已发送";
  const { address, notice } = box;
  const inbox = outgoing ? (sent && "data" in sent ? sent.data : undefined) : box.inbox;
  const messages = inbox?.messages ?? [];
  const shown = messages.filter(message => filter !== "未读" || message.unread || reading.has(message.id));
  const folder = outgoing ? "已发送" : "收件箱";

  useEffect(() => {
    if (review) {
      setFilter("已发送");
      setReading(new Set());
      setSent(null);
    }
  }, [review]);

  useEffect(() => {
    if (!outgoing) return;
    let current = true;
    setSent(null);
    const finish = begin("mail-sent:" + box.id, "正在查询已发送", false);
    void getSentMail(box.id).then(data => {
      if (current) {
        setSent({ data });
        finish();
      }
    }, cause => {
      if (!current) return;
      const error = campusError(cause, "暂时无法读取已发送邮件");
      setSent({ error });
      finish({ kind: "error", message: error });
    });
    return () => { current = false; finish(); };
  }, [outgoing, box.id, refresh, revision, review, attempt, begin]);

  function toggle(message: Header, open: boolean) {
    // Keep a newly read message visible until closed, even in the unread view.
    if (outgoing || (open && !message.unread)) return;
    setReading(previous => {
      const next = new Set(previous);
      if (open) next.add(message.id);
      else next.delete(message.id);
      return next;
    });
  }

  return <section className="inbox" aria-label={address + " " + folder}>
    <div className="inbox-heading">
      <div>
        <h4>{multiple ? address : folder}</h4>
        {inbox && <span>最近 {messages.length} 封 · 共 {inbox.total} 封</span>}
      </div>
      <SegmentedControl className="inbox-filter" aria-label="筛选邮件">
        {(["全部", "未读", "已发送"] as const).map(name =>
          <Action key={name} aria-pressed={filter === name} onClick={() => {
            if (name === filter) return;
            if (name === "已发送") {
              setReading(new Set());
              setSent(null);
            }
            setFilter(name);
          }}>{name}</Action>)}
      </SegmentedControl>
    </div>
    {outgoing && !sent ? <p role="status">正在查询已发送…</p>
      : outgoing && sent && "error" in sent ?
        <div className="message-failure"><span>{sent.error}</span><Button onClick={() => setAttempt(n => n + 1)}>重试</Button></div>
      : shown.length ? <ul>{shown.map(message =>
        <Message key={folder + message.id} box={box} message={message} outgoing={outgoing} onRead={onRead}
          onToggle={open => toggle(message, open)} write={write} />)}</ul>
      : outgoing ? <p role="status">暂无已发送邮件</p>
      : inbox?.total === 0 ? <p role="status">收件箱暂无邮件</p>
      : filter === "未读" ? <p role="status">最近 {messages.length} 封中没有未读邮件</p>
      : !notice && <p role="status">暂时无法读取最近来信，请进入邮箱查看。</p>}
  </section>;
}
