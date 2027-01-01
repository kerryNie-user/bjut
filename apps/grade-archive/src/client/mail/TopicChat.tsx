import { memo, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronLeft, LoaderCircle, Reply, ReplyAll, Send, X } from "lucide-react";
import type { MailMessage } from "../../domain/campus";
import { Action, Button, Disclosure, DisclosureTitle, TextArea } from "../components/ui";
import { displayName, quickReply, splitQuote, type Correspondent, type Letter, type Topic } from "./conversations";
import { fromMessage, type Box, type Draft } from "./draft";
import { MessageText, receivedTime, Recipients, type ReadHandler } from "./Message";
import { useVisibleMail } from "./useVisibleMail";

// The preview never goes into the email. The actual reference is Draft.replyToId.
export type ChatDraft = Draft & { selectedReply?: string };

type Props = {
  box: Box;
  person: Correspondent;
  topic: Topic;
  back: () => void;
  rename: ReactNode;
  onRead: ReadHandler;
  write: (value: Draft) => void;
  draft: ChatDraft | undefined;
  save: (value?: ChatDraft) => void;
  submit: (value: ChatDraft) => void;
  sending: boolean;
  showSent: () => void;
};

const Body = memo(function Body({ letter, body, address, write }: {
  letter: Letter; body: MailMessage; address: string; write: Props["write"];
}) {
  const { header, sent } = letter;
  const { text, quote } = splitQuote(body.text);
  const to = body.to ?? header.to ?? [];
  const cc = body.cc ?? header.cc ?? [];
  const replyTo = body.replyTo ?? header.replyTo;
  const all = !sent && fromMessage("全部回复", address, header, body, false).cc;
  return <>
    {text.trim() ? <MessageText text={text} /> : <small>没有文字正文，可进入邮箱查看原件。</small>}
    {quote && <Disclosure className="chat-quote">
      <DisclosureTitle>历史引用<ChevronDown size={13} aria-hidden="true" /></DisclosureTitle><MessageText text={quote} />
    </Disclosure>}
    <Disclosure className="chat-details">
      <DisclosureTitle>邮件详情{cc.length || to.length > 1 ? " · 多人" : ""}<ChevronDown size={13} aria-hidden="true" /></DisclosureTitle>
      <div className="chat-headers">
        <span dir="auto">{header.subject}</span>
        <Recipients label="发件人" values={[sent ? address : header.from]} />
        {!sent && !!replyTo?.length && <Recipients label="回复至" values={replyTo} />}
        {!!to.length && <Recipients label="收件人" values={to} />}
        {!!cc.length && <Recipients label="抄送" values={cc} />}
        {!sent && <div className="chat-options">
          <Button onClick={() => write(fromMessage("回复", address, header, body))}>
            <Reply size={14} aria-hidden="true" />回复此封
          </Button>
          {all && <Button onClick={() => write(fromMessage("全部回复", address, header, body))}>
            <ReplyAll size={14} aria-hidden="true" />全部回复
          </Button>}
        </div>}
      </div>
    </Disclosure>
  </>;
});

function QuickReply({ draft, save, submit, sending, showSent, target, write, locate, waiting, field, cancel }: Pick<Props,
  "draft" | "save" | "submit" | "sending" | "showSent" | "write"> & {
  target: ChatDraft | undefined; locate: () => void; waiting: boolean;
  field: RefObject<HTMLTextAreaElement | null>; cancel: () => void;
}) {
  const changed = !!draft && !!target && (draft.replyToId !== target.replyToId || draft.to !== target.to);
  const uncertain = draft?.uncertain;
  const valid = !!target?.to && !target.to.includes(",");
  const current = draft && target && !changed ? { ...target, text: draft.text } : draft ?? target;
  const enabled = valid && !changed && !uncertain && !sending;
  return <div className="chat-compose">
    {draft?.selectedReply && <div className="chat-selected-reply">
      <Reply size={13} aria-hidden="true" />
      <span title={draft.selectedReply}>回复「<bdi>{draft.selectedReply}</bdi>」</span>
      <Action aria-label="取消指定回复" disabled={sending || uncertain} onClick={cancel}><X size={14} /></Action>
    </div>}
    <div className="chat-route">
      {uncertain ? <>
        <strong>发送结果未知</strong>
        <Button onClick={showSent}>查看已发送</Button>
        <Button onClick={() => save({ ...draft, uncertain: false })}>已确认未发出</Button>
        <Button onClick={() => save()}>已确认发出，清除草稿</Button>
      </> : draft?.selectedReply && !target ? <span role="status">所选来信已不在当前主题，请重新选择。</span>
        : waiting ? <span role="status">正在读取最近来信…</span>
        : !target ? <Button onClick={locate}>定位最近来信，读取后可回复</Button>
        : !valid ? <Button onClick={() => write({ ...target, text: draft?.text ?? "" })}>核对收件人后写信</Button>
        : changed ? <>
          <span>{draft.selectedReply ? "回复地址已变化" : "最近来信已变化"}</span>
          <Button onClick={() => save({ ...target, text: draft.text })}>改为回复 <bdi>{target.to}</bdi></Button>
        </> : <span title={target.to}>{target.replyToId ? "仅回复" : "发送给"} <bdi dir="ltr">{target.to}</bdi></span>}
    </div>
    <div className="chat-input">
      <TextArea ref={field} rows={2} aria-label="会话正文" placeholder="输入邮件正文…" value={current?.text ?? ""}
        autoComplete="off" disabled={!enabled}
        onChange={e => save(target && (e.currentTarget.value || target.selectedReply)
          ? { ...target, text: e.currentTarget.value } : undefined)} />
      <Button variant="primary" aria-busy={sending} disabled={!enabled || !current?.text.trim()}
        onClick={() => { if (enabled && current?.text.trim()) submit(current); }}>
        {sending ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
        {sending ? "发送中" : "发送"}
      </Button>
    </div>
  </div>;
}

export function TopicChat(props: Props) {
  const { box, person, topic, onRead, back, write, draft, save, sending } = props;
  const { list, results, retrying, retry, scroll } = useVisibleMail(box.id, topic, onRead);
  const recent = topic.letters.findLastIndex(letter => !letter.sent);
  const reply = recent < 0 ? undefined : results.get(topic.letters[recent]!.key);
  const latest = quickReply(box, person, topic, reply && "body" in reply ? reply.body : undefined);
  const selectedId = draft?.selectedReply ? draft.replyToId : undefined;
  const selected = selectedId ? topic.letters.find(item => !item.sent && item.header.id === selectedId) : undefined;
  const result = selected && results.get(selected.key);
  // A previously read letter can be offscreen when a draft is reopened. Keep
  // the verified destination until its body is visible again, never retarget it.
  let target: ChatDraft | undefined = latest;
  if (draft?.selectedReply) {
    target = selected ? draft : undefined;
    if (selected && result && "body" in result) {
      target = { ...fromMessage("回复", box.address, selected.header, result.body, false), selectedReply: draft.selectedReply };
    }
  }
  const field = useRef<HTMLTextAreaElement>(null);
  const selectedAction = useRef<HTMLButtonElement>(null);
  const focusReply = useRef(false);
  useLayoutEffect(() => {
    if (!focusReply.current) return;
    focusReply.current = false;
    // The new preview shortens the scroll area, especially on small phones.
    selectedAction.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    field.current?.focus({ preventScroll: true });
  }, [draft]);
  function select(letter: Letter, body: MailMessage) {
    const preview = splitQuote(body.text).text.trim().replace(/\s+/g, " ").slice(0, 100);
    focusReply.current = true;
    save({ ...fromMessage("回复", box.address, letter.header, body, false), text: draft?.text ?? "",
      selectedReply: preview || letter.header.subject || "无文字正文" });
  }
  function cancel() {
    if (!draft) return;
    focusReply.current = true;
    const { selectedReply: _, ...original } = draft;
    save(draft.text ? { ...(latest ?? original), text: draft.text } : undefined);
  }
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const node = panel.current!;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: "nearest" });
  }, []);
  return <section className="chat-thread" tabIndex={-1} ref={panel} aria-label={topic.title + " 会话"}>
    <div className="chat-heading">
      <Action className="chat-back" onClick={back}><ChevronLeft size={16} aria-hidden="true" />全部主题</Action>
      <div className="chat-label">
        <h4 dir="auto" title={topic.title}>{topic.title}</h4>
        <small title={person.address}><bdi>{displayName(person)}</bdi> · {topic.letters.length} 封邮件</small>
      </div>
      {props.rename}
    </div>
    <ul className="chat-history" ref={list} onScroll={scroll} aria-label="往来邮件">
      {topic.letters.map(letter => {
        const { key, header, sent } = letter;
        const result = results.get(key);
        const body = letter.copy?.body ?? (result && "body" in result ? result.body : undefined);
        const error = result && "error" in result ? result.error : body?.readSynced === false ? "已读状态未同步" : "";
        return <li key={key} className={sent ? "chat-letter is-mine" : "chat-letter"}>
          <div className="chat-stamp">
            <bdi>{sent ? "我" : displayName(person)}</bdi>
            <time dateTime={header.receivedAt}>{receivedTime.format(Date.parse(header.receivedAt))}</time>
          </div>
          <div className="chat-line">
            <article className="chat-bubble">
              {body ? <Body body={body} letter={letter} address={box.address} write={write} /> :
                <small>{header.summary ? "摘要 · " + header.summary : !error && "正在读取正文…"}</small>}
              {error && <div className="message-failure">
                <span>{error}</span><Button disabled={retrying.has(key)} onClick={() => retry(letter)}>重试</Button>
              </div>}
            </article>
            {!sent && <Action className="chat-reply" aria-pressed={selectedId === header.id}
              ref={selectedId === header.id ? selectedAction : null}
              disabled={!body || sending || draft?.uncertain} onClick={() => body && select(letter, body)}>
              <Reply size={14} aria-hidden="true" />回复
            </Action>}
          </div>
        </li>;
      })}
    </ul>
    <QuickReply {...props} target={target} field={field} cancel={cancel}
      waiting={!selectedId && !reply && recent === topic.letters.length - 1}
      locate={() => list.current?.children[recent]?.scrollIntoView?.({ block: "center" })} />
  </section>;
}
