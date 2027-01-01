import { useState, type ReactNode } from "react";
import { ExternalLink, Mail, MailOpen, MessagesSquare, RefreshCw, SquarePen } from "lucide-react";
import { appendMailPage, refreshMailPage, withReadMessage, type Inbox, type MailOverview } from "../../domain/campus";
import { snapshots, getMailOverview, openMailbox } from "../api";
import { Action, Button, IconButton, IconTile, SegmentedControl, Select, useToast } from "../components/ui";
import { CampusPanel, campusError } from "../components/CampusPanel";
import { rowKey } from "../mail/letterReader";
import { InboxList } from "../mail/InboxList";
import type { Rename } from "../mail/ContactName";
import type { ReadHandler } from "../mail/Message";
import { useComposer } from "../mail/useComposer";
import { clientStorage } from "../runtime";
import "../mail.css";

const viewKey = "bjut:mail-view";
function preferChat() {
  try { return clientStorage().getItem(viewKey) === "chat"; }
  catch { return false; }
}

type MailboxesProps = {
  data: MailOverview;
  revision: number;
  refreshing: boolean;
  onRead: ReadHandler;
  onMore: (mailbox: string, page: Inbox, start: number) => void;
  onRename: Rename;
  chat: boolean;
  selected: string;
  modeSwitch: ReactNode;
  showMail: () => void;
};
function Mailboxes({ data, revision, refreshing, onRead, onMore, onRename, chat, selected, modeSwitch, showMail }: MailboxesProps) {
  const composer = useComposer();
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
    {!chat && <div className="campus-summary">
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
            <div className="mailbox-actions">
              <Button variant="primary" onClick={() => composer.write(box)}
                aria-label={data.mailboxes.length > 1 ? "写信 " + box.address : undefined}>
                <SquarePen size={15} aria-hidden="true" />{composer.drafts.has(box.id) ? "继续写信" : "写信"}
              </Button>
              <Button onClick={() => void enter(box.id)} disabled={opening !== null}
                aria-label={data.mailboxes.length > 1 ? `进入邮箱 ${box.address}` : "进入邮箱"}>
                <ExternalLink size={15} aria-hidden="true" />{opening === box.id ? "正在打开" : "进入邮箱"}
              </Button>
            </div>
          </div>
        ))}
      </div>
    </div>}
    {chat && !data.mailboxes.length && <p role="status">暂无绑定邮箱，请前往 MY 门户绑定。</p>}
    {data.mailboxes.map((box, index) => <InboxList onRead={onRead} box={box} multiple={data.mailboxes.length > 1}
      chat={chat} visible={!chat || box.id === selected} modeSwitch={index === 0 && modeSwitch} showMail={showMail}
      onRename={onRename}
      onMore={(page, start) => onMore(box.id, page, start)}
      write={draft => composer.write(box, draft)} refresh={revision} refreshing={refreshing} review={composer.review.get(box.id) ?? 0}
      revision={composer.revision.get(box.id) ?? 0} key={box.id} />)}
    {composer.sheet}
  </>;
}

function reconcileMail(previous: MailOverview, incoming: MailOverview): MailOverview {
  let changed = false;
  const mailboxes = incoming.mailboxes.map(box => {
    const inbox = previous.mailboxes.find(item => item.id === box.id && item.address === box.address)?.inbox;
    if (!inbox) return box;
    if (box.inbox) {
      const merged = refreshMailPage(inbox, box.inbox);
      if (merged === box.inbox) return box;
      changed = true;
      return { ...box, inbox: merged };
    }
    if (!box.notice) return box;
    changed = true;
    return { ...box, inbox };
  });
  return changed ? { ...incoming, mailboxes } : incoming;
}

const mailIssue = (data: MailOverview) => data.mailboxes.find(box => box.notice)?.notice;

export function MailPage() {
  // A MY login change remounts this page. Responses from its previous
  // instance must not repopulate the newly cleared mailbox snapshot.
  const [generation] = useState(snapshots.mail.generation);
  const [chat, setChat] = useState(preferChat);
  const [selected, setSelected] = useState("");
  const currentBox = (data: MailOverview) =>
    data.mailboxes.find(box => box.id === selected)?.id ?? data.mailboxes[0]?.id ?? "";
  function changeView(next: boolean, revalidate?: () => void) {
    if (next === chat) return;
    setChat(next);
    if (next) revalidate?.();
    try { clientStorage().setItem(viewKey, next ? "chat" : "mail"); }
    catch { /* Private browsing can disable storage. */ }
  }
  const modeSwitch = (revalidate?: () => void) => <SegmentedControl className="mail-view" aria-label="邮箱视图">
    <Action aria-pressed={!chat} onClick={() => changeView(false)}><Mail size={15} aria-hidden="true" />邮件</Action>
    <Action aria-pressed={chat} onClick={() => changeView(true, revalidate)}><MessagesSquare size={15} aria-hidden="true" />会话</Action>
  </SegmentedControl>;
  return (
    <CampusPanel<MailOverview> source="Mail" forceInitial={chat} issue={mailIssue} cache={snapshots.mail} reconcile={reconcileMail} title="我的邮箱"
      {...chat && { toolbar: (data, refresh, busy) => <div className="mail-toolbar">
        {modeSwitch()}
        {data && data.mailboxes.length > 1 && <Select aria-label="选择邮箱" value={currentBox(data)} onChange={setSelected}
          options={data.mailboxes.map(box => ({ value: box.id, label: box.address }))} />}
        <IconButton aria-label="刷新邮箱" data-tip="刷新邮箱" disabled={busy} onClick={refresh}>
          <RefreshCw size={16} className={busy ? "spin" : undefined} aria-hidden="true" />
        </IconButton>
      </div> }}
      placeholder={chat ? <p role="status">暂未读取到往来邮件</p> : <div className="campus-summary" aria-hidden="true">
      <div className="campus-metric"><IconTile icon={Mail} /><div><span>未读邮件</span><strong>—</strong></div></div>
      <div className="campus-items" />
    </div>} refreshLabel="刷新邮箱" load={getMailOverview}
      portal={{ href: "https://my.bjut.edu.cn/", label: "MY 门户" }}>
      {(data, update, query) => <Mailboxes revision={query.revision} refreshing={query.busy}
        key={JSON.stringify(data.mailboxes.map(box => [box.id, box.address]))} data={data}
        chat={chat} selected={currentBox(data)} modeSwitch={modeSwitch(query.revalidate)} showMail={() => setChat(false)}
        onRename={(scope, contact, name) => update(current => {
          if (generation !== snapshots.mail.generation()) return current;
          return { ...current, mailboxes: current.mailboxes.map(box => {
            if (box.contactBook?.scope !== scope) return box;
            const names = { ...box.contactBook.names };
            if (name) names[contact] = name;
            else delete names[contact];
            return { ...box, contactBook: { scope, names } };
          }) };
        })}
        onRead={(box, message) => update(current => {
          if (generation !== snapshots.mail.generation()) return current;
          const row = current.mailboxes.find(item => item.id === box)?.inbox?.messages.find(item => item.id === message.id);
          return row && rowKey(row, false) === rowKey(message, false) ? withReadMessage(current, box, message.id) : current;
        })}
        onMore={(id, page, start) => update(current =>
          generation !== snapshots.mail.generation() || current.checkedAt !== data.checkedAt ? current : {
            ...current, mailboxes: current.mailboxes.map(box => box.id === id && box.inbox
              ? { ...box, inbox: appendMailPage(box.inbox, page, start) } : box),
          })} />}
    </CampusPanel>
  );
}
