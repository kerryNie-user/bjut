import { useEffect, useState, type ReactNode } from "react";
import { History } from "lucide-react";
import type { Inbox } from "../../domain/campus";
import { useMailFolders } from "./useMailFolders";
import { Action, Button, SegmentedControl } from "../components/ui";
import { createLetterReader, rowKey } from "./letterReader";
import { ConversationView } from "./ConversationView";
import type { Rename } from "./ContactName";
import type { Box, Draft, Header } from "./draft";
import { Message, type ReadHandler } from "./Message";

type Props = {
  box: Box;
  chat: boolean;
  visible: boolean;
  modeSwitch: ReactNode;
  showMail: () => void;
  onRename: Rename;
  multiple: boolean;
  onRead: ReadHandler;
  onMore: (page: Inbox, start: number) => void;
  write: (draft: Draft) => void;
  refresh: number;
  refreshing: boolean;
  revision: number;
  review: number;
};

type Filter = "全部" | "未读" | "已发送";
export function InboxList({ box, multiple, onRead, onMore, write, refresh, refreshing, revision, review,
  chat, visible, modeSwitch, showMail, onRename }: Props) {
  const [reader] = useState(() => createLetterReader(box.id));
  const [filter, setFilter] = useState<Filter>("全部");
  const [reading, setReading] = useState(new Set<string>());
  const outgoing = filter === "已发送";
  const needSent = visible && (chat || outgoing);
  const { address, notice } = box;
  const { sent, reloadSent, loadMore, more, loadingMore } = useMailFolders(
    box, !needSent ? "inbox" : chat ? "both" : "sent", refresh, revision, onMore,
  );
  const inbox = outgoing ? sent.data : box.inbox;
  const messages = inbox?.messages ?? [];
  const shown = messages.filter(message => filter !== "未读" || message.unread || reading.has(message.id));
  const folder = outgoing ? "已发送" : "收件箱";

  function showSent() {
    showMail();
    setFilter("已发送");
    setReading(new Set());
    reloadSent();
  }

  useEffect(() => { if (review) showSent(); }, [review]);
  useEffect(() => {
    if (chat) setReading(previous => previous.size ? new Set() : previous);
  }, [chat]);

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

  const history = more && <div className="mail-history-more">
    <Button onClick={() => void loadMore()} disabled={loadingMore || refreshing || !!(needSent && sent.loading)}>
      <History size={15} aria-hidden="true" />{loadingMore ? "正在加载…" : "加载更早邮件"}
    </Button>
  </div>;
  return <section hidden={!visible} className={chat ? "inbox is-chat" : "inbox"} aria-label={address + " " + (chat ? "会话" : folder)}>
    {!chat && <div className="inbox-heading">
      <div>
        {modeSwitch}
        {multiple && <h4>{address}</h4>}
        {inbox && <span>最近 {messages.length} 封 · 共 {inbox.total} 封</span>}
      </div>
      <SegmentedControl className="inbox-filter" aria-label="筛选邮件">
        {(["全部", "未读", "已发送"] as const).map(name =>
          <Action key={name} aria-pressed={filter === name} onClick={() => {
            if (name === filter) return;
            if (name === "已发送") setReading(new Set());
            setFilter(name);
          }}>{name}</Action>)}
      </SegmentedControl>
    </div>}
    {needSent && sent.error && !sent.loading && <div className="message-failure">
      <span>已发送未更新 · {sent.error}</span><Button onClick={reloadSent}>重试</Button>
    </div>}
    <ConversationView reader={reader} refreshing={refreshing} active={chat && visible} box={box} refresh={refresh} sent={sent.data} onRead={onRead} write={write}
      onRename={onRename} history={history}
      fetching={refreshing || (!sent.error && !sent.data)}
      onSent={reloadSent} showSent={showSent} />
    {!chat && (outgoing && !sent.data ? !sent.error && <p role="status">正在查询已发送…</p>
      : shown.length ? <ul>{shown.map(message =>
        <Message reader={reader} key={rowKey(message, outgoing)} box={box} message={message} outgoing={outgoing} onRead={onRead}
          onToggle={open => toggle(message, open)} write={write} />)}</ul>
      : outgoing ? <p role="status">暂无已发送邮件</p>
      : inbox?.total === 0 ? <p role="status">收件箱暂无邮件</p>
      : filter === "未读" ? <p role="status">最近 {messages.length} 封中没有未读邮件</p>
      : !notice && <p role="status">暂时无法读取最近来信，请进入邮箱查看。</p>)}
    {!chat && history}
  </section>;
}
