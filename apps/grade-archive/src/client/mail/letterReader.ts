import type { MailMessage } from "../../domain/campus";
import { getMailMessage } from "../api";
import type { Header } from "./draft";

// A restored index intentionally omits recipients and previews. Enriching
// it on first refresh must not collapse a message the user has just opened.
export function rowKey({ id, receivedAt, from, subject }: Header, sent: boolean) {
  return JSON.stringify([sent, id, receivedAt, from, subject]);
}

// An ID is unique only in its own mailbox and folder. A changed header must
// never reuse the routing, attachments or text of an older row with that ID.
export function letterKey(message: Header, sent: boolean) {
  const { id, from, receivedAt, subject, to, cc, replyTo, summary, pageStart } = message;
  return JSON.stringify([sent, id, from, receivedAt, subject, to, cc, replyTo, summary, pageStart]);
}

// Owned by a single InboxList. No message content or promises go to storage.
export function createLetterReader(mailbox: string) {
  const ready = new Map<string, MailMessage>();
  const pending = new Map<string, Promise<MailMessage>>();
  function peek(message: Header, sent: boolean) {
    if (message.unread && !sent) return;
    return ready.get(letterKey(message, sent));
  }
  function read(message: Header, sent: boolean): Promise<MailMessage> {
    const key = letterKey(message, sent);
    const shared = pending.get(key);
    if (shared) return shared;
    const cached = peek(message, sent);
    if (cached) {
      ready.delete(key);
      ready.set(key, cached);
      return Promise.resolve(cached);
    }
    ready.delete(key);
    const request = message.pageStart ? getMailMessage(mailbox, message.id, sent ? "sent" : undefined, message.pageStart)
      : sent ? getMailMessage(mailbox, message.id, "sent") : getMailMessage(mailbox, message.id);
    const result = request.then(body => {
      if (body.readSynced !== false && body.text.length <= 128 * 1024) {
        ready.set(key, body);
        if (ready.size > 40) ready.delete(ready.keys().next().value!);
      }
      return body;
    }).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  }
  return { read, peek };
}

export type LetterReader = ReturnType<typeof createLetterReader>;
