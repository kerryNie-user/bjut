import type { MailMessage } from "../../domain/campus";
import { contact, headerList } from "./addresses";
import { stripReplyPrefixes } from "./quotes";
import { emptyDraft, fromMessage, type Box, type Draft, type Header } from "./draft";

export type Letter = { key: string; header: Header; sent: boolean; copy?: SentCopy };
export type Topic = { key: string; title: string; letters: Letter[]; unread: number };
type Peer = { key: string; name: string; address: string };
export type Correspondent = Peer & { topics: Topic[]; unread: number; remark?: string | undefined };
export const displayName = (person: Correspondent) => person.remark || person.name;
export type SentCopy = { peer: Peer; header: Header; body: MailMessage; previous: ReadonlySet<string> };

// The saved message ID can link a reply to its original contact even when
// Reply-To differs from From. Other server rows retain their own recipients.
export function sentCopy(id: string, box: Box, { key, address, name }: Peer, draft: Draft, sent: Header[] = []): SentCopy {
  return {
    previous: new Set(sent.filter(row => !row.pageStart).map(row => row.id)),
    peer: { key, address, name },
    header: { id, from: box.address, to: [draft.to], receivedAt: new Date().toISOString(), unread: false,
      subject: draft.subject, summary: draft.text.slice(0, 300) },
    body: { text: draft.text },
  };
}

export function topicTitle(subject: string) {
  const title = stripReplyPrefixes(subject);
  return !title || title === "(无主题)" ? "（无主题）" : title;
}

// Receipts and the stored message can have different IDs. Only a new row
// in this thread can replace a temporary preview, one row per preview.
// Only an exact ID ever assigns local content or Reply-To to a server row.
export function reconcileSent(sent: Header[], copies: Map<string, SentCopy>) {
  if (!copies.size || !sent.length) return copies;
  const rows = new Map(sent.map(row => [row.id, row]));
  const available = [...rows.values()].filter(row => !row.pageStart && !copies.has(row.id));
  const retired = new Set<string>();
  const pending = new Map(copies);
  for (const [id, copy] of copies) {
    if (rows.has(id)) continue;
    const recipients = new Set(headerList(copy.header.to ?? []).map(email => email.toLowerCase()));
    recipients.add(copy.peer.key);
    const title = topicKey(copy.header.subject);
    const row = available.find(item =>
      !copy.previous.has(item.id) && !retired.has(item.id) && topicKey(item.subject) === title &&
      headerList(item.to ?? []).some(email => recipients.has(email.toLowerCase())));
    if (row) {
      pending.delete(id);
      retired.add(row.id);
    }
  }
  if (!retired.size) return copies;
  // A later refresh must not retire a second preview with the same row.
  for (const [id, copy] of pending) {
    if (!rows.has(id)) pending.set(id, { ...copy, previous: new Set([...copy.previous, ...retired]) });
  }
  return pending;
}

function topicKey(subject: string) {
  return topicTitle(subject).replace(/\s+/g, " ").toLowerCase();
}

function peers(box: Box, { header, sent, key }: Letter) {
  const source = sent ? header.to ?? [] : [header.from];
  const addresses = headerList(source);
  if (!sent && !addresses.length && header.replyTo) {
    const replies = headerList(header.replyTo);
    if (replies.length === 1) addresses.push(replies[0]!);
  }
  if (!addresses.length) {
    // A display name is not a delivery address. Never infer one from the subject.
    const name = source.join("、").trim();
    return [{ name: name || (sent ? "收件人未知" : "发件人未知"), address: "",
      key: name && name !== "未知发件人" ? "label:" + name : "unknown:" + key }];
  }
  const names = new Map(source.map(contact).map(({ name, address }) => [address.toLowerCase(), name]));
  const other = addresses.filter(address => address.toLowerCase() !== box.address.toLowerCase());
  return (other.length ? other : addresses).map(address => {
    const key = address.toLowerCase();
    const name = names.get(key) || (!sent && !header.from.includes("@") ? header.from.trim() : "") || address;
    return { name, address, key };
  });
}

// Build a view of the two folders, never a second copy of the mailbox.
// Only direct recipients index sent mail. Cc/Bcc must not become reply targets.
export function conversations(box: Box, sent: Header[], copies = new Map<string, SentCopy>()) {
  const contacts = new Map<string, Correspondent>();
  const topics = new Map<string, Topic>();
  const letters: Letter[] = [
    ...(box.inbox?.messages ?? []).map(header => ({ header, sent: false, key: "in:" + header.id })),
  ];
  const outgoing = new Map(sent.map(row => [row.id, row]));
  const previews = reconcileSent(sent, copies);
  for (const [id, copy] of previews) {
    if (!outgoing.has(id)) outgoing.set(id, copy.header);
  }
  for (const [id, row] of outgoing) {
    const copy = previews.get(id);
    const header = copy ? { ...copy.header, ...row } : row;
    letters.push({ header, sent: true, key: "out:" + id, ...(copy && { copy }) });
  }
  letters.sort((a, b) => Date.parse(b.header.receivedAt) - Date.parse(a.header.receivedAt));
  const seen = new Set<string>();
  for (const letter of letters) {
    if (seen.has(letter.key)) continue;
    seen.add(letter.key);
    const title = topicTitle(letter.header.subject);
    for (const peer of letter.copy ? [letter.copy.peer] : peers(box, letter)) {
      let person = contacts.get(peer.key);
      if (!person) {
        person = { ...peer, topics: [], unread: 0, remark: box.contactBook?.names[peer.key] };
        contacts.set(peer.key, person);
      } else if (person.name === person.address && peer.name !== peer.address) {
        person.name = peer.name;
      }
      const key = JSON.stringify([box.id, peer.key, topicKey(letter.header.subject)]);
      let topic = topics.get(key);
      if (!topic) {
        topic = { key, title, letters: [], unread: 0 };
        topics.set(key, topic);
        person.topics.push(topic);
      }
      topic.letters.push(letter);
      if (!letter.sent && letter.header.unread) {
        topic.unread++;
        person.unread++;
      }
    }
  }
  for (const topic of topics.values()) topic.letters.reverse();
  return Array.from(contacts.values());
}

// Always route a reply using the actual incoming letter, including its Reply-To.
// A sent-only topic can continue as a new email to the selected address.
export function quickReply(box: Box, person: Correspondent, topic: Topic, body?: MailMessage): Draft | undefined {
  const incoming = topic.letters.findLast(letter => !letter.sent);
  if (incoming) {
    if (!body) return;
    return fromMessage("回复", box.address, incoming.header, body, false);
  }
  return { ...emptyDraft(), to: person.address, subject: topic.title === "（无主题）" ? "" : topic.title };
}
