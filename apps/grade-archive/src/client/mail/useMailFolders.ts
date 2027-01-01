import { useEffect, useState } from "react";
import { appendMailPage, refreshMailPage, type Inbox } from "../../domain/campus";
import { getMailHistory, getSentMail } from "../api";
import { campusError } from "../components/CampusPanel";
import { useToast } from "../components/ui";
import type { Box } from "./draft";

type SentResult = { data?: Inbox; error?: string; loading?: boolean };

function hasMore(folder: Inbox | undefined): folder is Inbox {
  return !!folder?.messages.length && folder.messages.length < folder.total;
}

export function useMailFolders(box: Box, view: "inbox" | "sent" | "both", refresh: string,
  revision: number, onMore: (page: Inbox, start: number) => void) {
  const [sent, setSent] = useState<SentResult>({});
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const { begin } = useToast();
  const needSent = view !== "inbox";
  const incoming = view !== "sent" ? box.inbox : undefined;
  const outgoing = needSent ? sent.data : undefined;

  useEffect(() => {
    if (!needSent) return;
    let current = true;
    setSent(previous => ({ ...previous, loading: true }));
    const finish = begin("mail-sent:" + box.id, "正在查询已发送", false);
    async function query() {
      try {
        const data = await getSentMail(box.id);
        if (!current) return;
        setSent(previous => ({ data: refreshMailPage(previous.data, data) }));
        finish();
      } catch (cause) {
        if (!current) return;
        const error = campusError(cause, "暂时无法读取已发送邮件");
        setSent(previous => ({ ...previous, loading: false, error }));
        finish({ kind: "error", message: error });
      }
    }
    queueMicrotask(() => { if (current) void query(); });
    return () => { current = false; finish(); };
  }, [needSent, box.id, refresh, revision, attempt, begin]);

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    const finish = begin("mail-history:" + box.id, "正在查询更早邮件", false);
    async function load(folder: "inbox" | "sent", current: Inbox) {
      const start = current.messages.length;
      const page = await getMailHistory(box.id, folder, start);
      const merged = appendMailPage(current, page, start);
      if (merged.messages.length === start && page.total > start) throw new Error();
      if (folder === "inbox") onMore(page, start);
      else setSent(previous => previous.data !== current ? previous : { ...previous, data: merged });
    }
    const results = await Promise.allSettled([
      hasMore(incoming) && load("inbox", incoming),
      hasMore(outgoing) && load("sent", outgoing),
    ]);
    const failed = results.find(item => item.status === "rejected");
    if (failed) finish({ kind: "error", message: campusError(failed.reason, "无法加载更早邮件，请刷新邮箱后重试") });
    else finish();
    setLoadingMore(false);
  }

  return { sent, reloadSent: () => setAttempt(n => n + 1), loadMore, loadingMore,
    more: hasMore(incoming) || hasMore(outgoing) };
}
