import { useState } from "react";
import { ExternalLink, Mail, MailOpen, SquarePen } from "lucide-react";
import { withReadMessage, type MailOverview } from "../../domain/campus";
import { snapshots, getMailOverview, openMailbox } from "../api";
import { Button, IconTile, useToast } from "../components/ui";
import { CampusPanel, campusError } from "../components/CampusPanel";
import { InboxList } from "../mail/InboxList";
import type { ReadHandler } from "../mail/Message";
import { useComposer } from "../mail/useComposer";
import "../mail.css";

function Mailboxes({ data, onRead }: { data: MailOverview; onRead: ReadHandler }) {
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
    </div>
    {data.mailboxes.map(box => <InboxList onRead={onRead} box={box} multiple={data.mailboxes.length > 1}
      write={draft => composer.write(box, draft)} refresh={data.checkedAt} review={composer.review.get(box.id) ?? 0}
      revision={composer.revision.get(box.id) ?? 0} key={box.id} />)}
    {composer.sheet}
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
      {(data, update) => <Mailboxes key={JSON.stringify(data.mailboxes.map(box => [box.id, box.address]))} data={data} onRead={(box, id) =>
        update(current => withReadMessage(current, box, id))} />}
    </CampusPanel>
  );
}
