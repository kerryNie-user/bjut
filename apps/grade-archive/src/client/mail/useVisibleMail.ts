import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MailMessage } from "../../domain/campus";
import { campusError } from "../components/CampusPanel";
import type { Topic, Letter } from "./conversations";
import type { ReadHandler } from "./Message";
import { letterKey, type LetterReader } from "./letterReader";

type Result = { body: MailMessage } | { error: string };

// The provider marks a successful inbox read as seen. Never request bodies
// while browsing the address book, topic list or offscreen history.
export function useVisibleMail(mailbox: string, topic: Topic, onRead: ReadHandler, reader: LetterReader, refreshing: boolean) {
  const list = useRef<HTMLUListElement>(null);
  const pending = useRef(new Set<string>());
  const requested = useRef(new Set<string>());
  const [results, setResults] = useState(() => {
    const cached = new Map<string, Result>();
    for (const { header, sent } of topic.letters) {
      const body = reader.peek(header, sent);
      if (body) cached.set(letterKey(header, sent), { body });
    }
    return cached;
  });
  const [retrying, setRetrying] = useState(new Set<string>());
  const atBottom = useRef(true);
  const lastKey = topic.letters.at(-1)?.key;

  useLayoutEffect(() => { atBottom.current = true; }, [lastKey]);

  // WebKit can clamp scrollTop when a receipt is reconciled with the
  // server row, even when its ID has not changed. Follow the updated list
  // only while pinned, so reading older mail is not interrupted.
  useLayoutEffect(() => {
    const node = list.current!;
    if (atBottom.current) node.scrollTop = node.scrollHeight;
  }, [topic.letters, results]);

  function scroll() {
    const node = list.current!;
    atBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 6;
  }

  async function load({ header, sent }: Letter) {
    const key = letterKey(header, sent);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    let result: Result;
    try {
      const body = await reader.read(header, sent);
      result = { body };
      if (!sent && body.readSynced) onRead(mailbox, header);
    } catch (cause) {
      result = { error: campusError(cause, "正文暂时无法读取") };
    }
    pending.current.delete(key);
    setResults(previous => new Map(previous).set(key, result));
    setRetrying(previous => {
      if (!previous.has(key)) return previous;
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  }

  useEffect(() => {
    if (refreshing) return;
    const elements = Array.from(list.current!.children);
    const visible = new Set<Element>();
    let active = true;
    function readVisible() {
      if (!active || document.hidden) return;
      for (let index = elements.length - 1; index >= 0 && pending.current.size < 2; index--) {
        const letter = topic.letters[index]!;
        const key = letterKey(letter.header, letter.sent);
        if (!visible.has(elements[index]!) || requested.current.has(key)) continue;
        // An observer may run after a response but before React commits it.
        // Only an explicit retry should request the same letter again.
        requested.current.add(key);
        void load(letter);
      }
    }
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio > 0) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      readVisible();
    }, { threshold: [0, 0.01] });
    elements.forEach((element, index) => {
      const letter = topic.letters[index]!;
      if (letter.copy || results.has(letterKey(letter.header, letter.sent))) return;
      if (observer) observer.observe(element);
      else visible.add(element);
    });
    if (!observer) queueMicrotask(readVisible);
    document.addEventListener("visibilitychange", readVisible);
    return () => {
      active = false;
      observer?.disconnect();
      document.removeEventListener("visibilitychange", readVisible);
    };
  }, [topic, results, mailbox, reader, refreshing]);

  function retry(letter: Letter) {
    setRetrying(previous => new Set(previous).add(letterKey(letter.header, letter.sent)));
    void load(letter);
  }
  return { list, results, retrying, retry, scroll };
}
