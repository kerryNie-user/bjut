import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Plus, UsersRound } from "lucide-react";
import type { Inbox } from "../../domain/campus";
import { Action, Button } from "../components/ui";
import { conversations, displayName, reconcileSent, sentCopy, type Correspondent, type SentCopy, type Topic } from "./conversations";
import { ContactName, type Rename } from "./ContactName";
import { emptyDraft, type Box, type Draft } from "./draft";
import type { LetterReader } from "./letterReader";
import type { ReadHandler } from "./Message";
import { TopicChat } from "./TopicChat";
import { useDelivery } from "./useDelivery";
import "./conversations.css";

type Props = {
  reader: LetterReader;
  refreshing: boolean;
  active: boolean;
  box: Box;
  refresh: number;
  sent: Inbox | undefined;
  fetching: boolean;
  onRead: ReadHandler;
  onRename: Rename;
  history: ReactNode;
  write: (draft: Draft) => void;
  onSent: () => void;
  showSent: () => void;
};

const shortDate = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function Unread({ count }: { count: number }) {
  return count ? <span className="chat-unread" aria-label={count + " 封未读"}>{count}</span> : null;
}

const ContactList = memo(function ContactList({ people, selected, choose }: {
  people: Correspondent[]; selected: string; choose: (key: string) => void;
}) {
  const names = new Map<string, number>();
  for (const name of people.map(displayName)) names.set(name, (names.get(name) ?? 0) + 1);
  return <div className="chat-contacts">
    <div className="chat-heading"><h4><UsersRound size={16} aria-hidden="true" />联系人</h4><small>{people.length} 位</small></div>
    <ul aria-label="联系人">{people.map(person =>
      <li key={person.key}><Action className="chat-contact" title={person.address || undefined}
        aria-pressed={selected === person.key} onClick={() => choose(person.key)}>
        <span className="chat-avatar" aria-hidden="true">{Array.from(displayName(person))[0]?.toUpperCase()}</span>
        <span className="chat-label">
          <strong><bdi>{displayName(person)}</bdi></strong>
          {names.get(displayName(person))! > 1 && person.address && <small dir="ltr">{person.address}</small>}
          <small>{person.topics.length} 个主题</small>
        </span>
        <Unread count={person.unread} />
      </Action></li>
    )}</ul>
  </div>;
});

function TopicList({ person, choose, back, write, drafts, restore, rename }: {
  person: Correspondent; choose: (topic: Topic) => void; back: () => void;
  write: Props["write"]; drafts: Map<string, Draft>;
  rename: ReactNode;
  restore: (node: HTMLButtonElement | null, key: string) => void;
}) {
  const name = displayName(person);
  return <section className="chat-topics" aria-label={name + "的会话主题"}>
    <div className="chat-heading">
      <Action className="chat-back chat-mobile" onClick={back}><ChevronLeft size={16} aria-hidden="true" />联系人</Action>
      <div className="chat-label">
        <h4 title={name}><bdi>{name}</bdi></h4>
        {person.address && person.address !== name && <small title={person.address} dir="ltr">{person.address}</small>}
      </div>
      {rename}
      <Button onClick={() => write({ ...emptyDraft(), to: person.address })}>
        <Plus size={15} aria-hidden="true" />新主题
      </Button>
    </div>
    <ul aria-label="会话主题">{person.topics.map(topic => {
      const latest = topic.letters.at(-1)!;
      const draft = drafts.get(topic.key);
      return <li key={topic.key}>
        <Action className="chat-topic" ref={node => restore(node, topic.key)} onClick={() => choose(topic)}>
          <span className="chat-topic-title">
            <strong dir="auto">{topic.title}</strong>
            <Unread count={topic.unread} />
          </span>
        <time dateTime={latest.header.receivedAt}>{shortDate.format(Date.parse(latest.header.receivedAt))}</time>
          <small className="chat-excerpt">
            {draft?.text && <em>{draft.uncertain ? "待核实" : "草稿"}</em>}
            <bdi>{draft?.text || (latest.sent ? "我 · " + (latest.header.summary || "已发送") : latest.header.summary) || "查看往来邮件"}</bdi>
          </small>
          <small>{topic.letters.length} 封<ChevronRight size={14} aria-hidden="true" /></small>
        </Action>
      </li>;
    })}</ul>
  </section>;
}

export function ConversationView({ reader, refreshing, active, box, refresh, sent, fetching, onRead, write, onSent, showSent, onRename, history }: Props) {
  const [selected, setSelected] = useState("");
  const [opened, setOpened] = useState("");
  const returnTo = useRef("");
  const [drafts, setDrafts] = useState(new Map<string, Draft>());
  const [copies, setCopies] = useState(new Map<string, SentCopy>());
  useEffect(() => { setCopies(previous => previous.size ? new Map() : previous); }, [refresh]);
  useEffect(() => {
    if (sent) setCopies(current => reconcileSent(sent.messages, current));
  }, [sent]);
  const { sending, deliver } = useDelivery(box);
  const people = useMemo(() => active ? conversations(box, sent?.messages ?? [], copies) : [], [active, box, sent, copies]);
  const choose = useCallback((key: string) => {
    returnTo.current = "";
    setSelected(key);
    setOpened("");
  }, []);
  if (!active) return null;

  const chosen = people.find(item => item.key === selected);
  const person = chosen ?? people[0];
  if (!person) return <div className="mail-chat"><p role="status">
    {fetching ? "正在查询往来邮件…" : "暂无可显示的往来邮件"}
  </p>{history}</div>;
  const topic = chosen?.topics.find(item => item.key === opened);
  const rename = <ContactName key={person.key} box={box} person={person} onRename={onRename} />;

  function restore(node: HTMLButtonElement | null, key: string) {
    if (!node || returnTo.current !== key) return;
    returnTo.current = "";
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: "nearest" });
  }
  function save(key: string, draft?: Draft) {
    setDrafts(previous => {
      const next = new Map(previous);
      if (draft) next.set(key, draft);
      else next.delete(key);
      return next;
    });
  }

  return <div className="mail-chat" data-level={topic ? "thread" : chosen ? "topics" : "people"}>
    <ContactList people={people} selected={person.key} choose={choose} />
    {topic ? <TopicChat reader={reader} refreshing={refreshing} key={topic.key} box={box} topic={topic} person={person} onRead={onRead} rename={rename}
      back={() => { returnTo.current = topic.key; setOpened(""); }} write={write} showSent={showSent} sending={sending}
      draft={drafts.get(topic.key)} save={draft => save(topic.key, draft)}
      submit={draft => void deliver(draft, (failure, sentId) => {
        if (failure) save(topic.key, { ...draft, uncertain: failure.uncertain });
        else {
          if (sentId) {
            const copy = sentCopy(sentId, box, person, draft, sent?.messages);
            setCopies(previous => new Map(previous).set(sentId, copy));
          }
          save(topic.key);
          onSent();
        }
      })} /> :
      <TopicList key={person.key} person={person} back={() => choose("")} write={write} drafts={drafts} restore={restore} rename={rename}
        choose={next => { setSelected(person.key); setOpened(next.key); }} />}
    {history}
  </div>;
}
