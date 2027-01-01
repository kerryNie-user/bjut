import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, LoaderCircle, Reply, ReplyAll, Send } from "lucide-react";
import type { MailMessage } from "../../domain/campus";
import { Action, Button, TextArea } from "../components/ui";
import { headerList } from "./addresses";
import { QuoteHistory } from "./QuoteHistory";
import { displaySubject, quotedHistory, splitQuote, withoutSenderSignature } from "./quotes";
import { displayName, quickReply, type Correspondent, type Letter, type Topic } from "./conversations";
import { fromMessage, type Box, type Draft } from "./draft";
import { letterKey, type LetterReader } from "./letterReader";
import { MessageText, receivedTime, Recipients, type ReadHandler } from "./Message";
import { useVisibleMail } from "./useVisibleMail";
import { Attachments } from "./Attachments";

type Props = {
  reader: LetterReader;
  refreshing: boolean;
  box: Box;
  person: Correspondent;
  topic: Topic;
  back: () => void;
  rename: ReactNode;
  onRead: ReadHandler;
  write: (value: Draft) => void;
  draft: Draft | undefined;
  save: (value?: Draft) => void;
  submit: (value: Draft) => void;
  sending: boolean;
  showSent: () => void;
};

const Body = memo(function Body({ letter, body, box, write, disabled, failure }: {
  letter: Letter; body: MailMessage; box: Box; write: Props["write"]; disabled: boolean; failure: ReactNode;
}) {
  const id = useId();
  const [showQuote, setShowQuote] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const actions = useRef<HTMLDivElement>(null);
  const { header, sent } = letter;
  const { address } = box;
  const { text: content, quote } = useMemo(() => splitQuote(body.text), [body.text]);
  const history = useMemo(() => quotedHistory(quote), [quote]);
  const text = sent ? content : withoutSenderSignature(content, header.from);
  const to = body.to ?? header.to ?? [];
  const cc = body.cc ?? header.cc ?? [];
  const replyTo = body.replyTo ?? header.replyTo;
  const sender = headerList([header.from]);
  const replies = headerList(replyTo ?? []);
  const duplicateReplyTo = sender.length === 1 && replies.length === 1 &&
    replies[0]!.toLowerCase() === sender[0]!.toLowerCase();
  const all = !sent && fromMessage("全部回复", address, header, body, false).cc;
  // Keep the controls in sight when the last message expands below the fold.
  useLayoutEffect(() => {
    if (!showQuote && !showDetails) return;
    const tools = actions.current!;
    const list = tools.closest(".chat-history");
    if (!list) return;
    const offset = tools.getBoundingClientRect().top - list.getBoundingClientRect().top;
    if (offset > 8) list.scrollTop += offset - 8;
  }, [showQuote, showDetails]);
  return <>
    <article className="chat-bubble">
      {text.trim() ? <MessageText text={text} /> : !body.attachmentCount && <small>没有文字正文，可进入邮箱查看原件。</small>}
      <Attachments body={body} box={box} message={header} outgoing={sent} />
      {failure}
    </article>
    <div className="chat-actions" ref={actions}>
      {quote && <Action className="chat-toggle" aria-expanded={showQuote} aria-controls={id + "-quote"}
        onClick={() => setShowQuote(!showQuote)}>
        历史引用<ChevronDown size={13} aria-hidden="true" />
      </Action>}
      <Action className="chat-toggle" aria-expanded={showDetails} aria-controls={id + "-details"}
        onClick={() => setShowDetails(!showDetails)}>
        邮件详情{!!(cc.length || to.length > 1) && <span className="chat-multi">· 多人</span>}
        <ChevronDown size={13} aria-hidden="true" />
      </Action>
      {!sent && <Action className="chat-reply" aria-haspopup="dialog" disabled={disabled}
        onClick={() => write(fromMessage("回复", address, header, body))}>
        <Reply size={14} aria-hidden="true" />回复
      </Action>}
    </div>
    {quote && <div className="chat-quote" id={id + "-quote"} hidden={!showQuote}>
      <QuoteHistory history={history} />
    </div>}
    <div className="chat-headers" id={id + "-details"} hidden={!showDetails}>
      <span dir="auto">{displaySubject(header.subject)}</span>
      <Recipients label="发件人" values={[sent ? address : header.from]} />
      {!sent && !!replyTo?.length && !duplicateReplyTo && <Recipients label="回复至" values={replyTo} />}
      {!!to.length && <Recipients label="收件人" values={to} />}
      {!!cc.length && <Recipients label="抄送" values={cc} />}
      {all && <div className="chat-options">
        <Button disabled={disabled} onClick={() => write(fromMessage("全部回复", address, header, body))}>
          <ReplyAll size={14} aria-hidden="true" />全部回复
        </Button>
      </div>}
    </div>
  </>;
});

function QuickReply({ draft, save, submit, sending, showSent, target, write, locate, waiting }: Pick<Props,
  "draft" | "save" | "submit" | "sending" | "showSent" | "write"> & {
  target: Draft | undefined; locate: () => void; waiting: boolean;
}) {
  const changed = !!draft && !!target && (draft.replyToId !== target.replyToId || draft.to !== target.to);
  const uncertain = draft?.uncertain;
  const valid = !!target?.to && !target.to.includes(",");
  const current = draft && target && !changed ? { ...target, text: draft.text } : draft ?? target;
  const enabled = valid && !changed && !uncertain && !sending;
  return <div className="chat-compose">
    <div className="chat-route">
      {uncertain ? <>
        <strong>发送结果未知</strong>
        <Button onClick={showSent}>查看已发送</Button>
        <Button onClick={() => save({ ...draft, uncertain: false })}>已确认未发出</Button>
        <Button onClick={() => save()}>已确认发出，清除草稿</Button>
      </> : waiting ? <span role="status">正在读取最近来信…</span>
        : !target ? <Button onClick={locate}>定位最近来信，读取后可回复</Button>
        : !valid ? <Button onClick={() => write({ ...target, text: draft?.text ?? "" })}>核对收件人后写信</Button>
        : changed ? <>
          <span>最近来信已变化</span>
          <Button onClick={() => save({ ...target, text: draft.text })}>改为回复 <bdi>{target.to}</bdi></Button>
        </> : <span title={target.to}>{target.replyToId ? "仅回复" : "发送给"} <bdi dir="ltr">{target.to}</bdi></span>}
    </div>
    <div className="chat-input">
      <TextArea rows={2} aria-label="会话正文" placeholder="输入邮件正文…" value={current?.text ?? ""}
        autoComplete="off" disabled={!enabled}
        onChange={e => save(target && e.currentTarget.value ? { ...target, text: e.currentTarget.value } : undefined)} />
      <Button variant="primary" aria-busy={sending} disabled={!enabled || !current?.text.trim()}
        onClick={() => { if (enabled && current?.text.trim()) submit(current); }}>
        {sending ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
        {sending ? "发送中" : "发送"}
      </Button>
    </div>
  </div>;
}

export function TopicChat(props: Props) {
  const { box, person, topic, onRead, back, write, draft, sending } = props;
  const { list, results, retrying, retry, scroll } = useVisibleMail(box.id, topic, onRead, props.reader, props.refreshing);
  const recent = topic.letters.findLastIndex(letter => !letter.sent);
  const reply = recent < 0 ? undefined : results.get(letterKey(topic.letters[recent]!.header, false));
  const target = quickReply(box, person, topic, reply && "body" in reply ? reply.body : undefined);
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
        const { header, sent } = letter;
        const key = letterKey(header, sent);
        const result = results.get(key);
        const body = letter.copy?.body ?? (result && "body" in result ? result.body : undefined);
        const error = result && "error" in result ? result.error : body?.readSynced === false ? "已读状态未同步" : "";
        const failure = error && <div className="message-failure">
          <span>{error}</span><Button disabled={retrying.has(key)} onClick={() => retry(letter)}>重试</Button>
        </div>;
        return <li key={letter.key} className={sent ? "chat-letter is-mine" : "chat-letter"}>
          <div className="chat-stamp">
            <bdi>{sent ? "我" : displayName(person)}</bdi>
            <time dateTime={header.receivedAt}>{receivedTime.format(Date.parse(header.receivedAt))}</time>
          </div>
          {body ? <Body body={body} letter={letter} box={box} write={write} failure={failure}
            disabled={props.refreshing || sending || !!draft?.uncertain} /> :
            <article className="chat-bubble">{failure || <small>正在读取正文…</small>}</article>}
        </li>;
      })}
    </ul>
    <QuickReply {...props} target={props.refreshing ? undefined : target}
      waiting={props.refreshing || (!reply && recent === topic.letters.length - 1)}
      locate={() => list.current?.children[recent]?.scrollIntoView?.({ block: "center" })} />
  </section>;
}
