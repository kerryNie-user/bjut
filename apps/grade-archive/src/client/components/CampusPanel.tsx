import { Anchor, IconButton, Panel, PanelHeading, useToast } from "./ui";
import { useCampusLink } from "../hooks/useCampusLink";
import { usePageLoading } from "../hooks/usePageLoading";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import type { PageCache } from "../page-cache";
import { onRefresh } from "../startup";
import { ApiError } from "../api";
import "../campus.css";

interface PanelProps<T> {
  title: string;
  source?: "Mail" | "Billing";
  issue?: (value: T) => string | undefined;
  cache: PageCache<T>;
  reconcile?: (previous: T, incoming: T) => T;
  refreshLabel?: string;
  toolbar?: (data: T | null, refresh: () => void, busy: boolean) => ReactNode;
  portal: { href: string; label: string };
  load: (refresh?: boolean) => Promise<T>;
  placeholder?: ReactNode;
  footer?: ReactNode | ((refresh: () => void, busy: boolean) => ReactNode);
  autoRefresh?: boolean;
  forceInitial?: boolean;
  children: (data: T, update: (apply: (current: T) => T) => void,
    query: { revision: number; revalidate: () => void; busy: boolean }) => ReactNode;
}

const checkedTime = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function needsSettings(error: unknown) {
  return error instanceof ApiError && ["MISSING_CREDENTIALS", "AUTHENTICATION_FAILED", "CREDENTIAL_STORE_ERROR"].includes(error.code);
}

export function campusError(error: unknown, fallback: string) {
  return error instanceof ApiError && error.code !== "INVALID_RESPONSE" ? error.message : fallback;
}

export function CampusPanel<T extends { checkedAt: string; notice?: string | undefined }>({ title, source, issue, cache, reconcile, refreshLabel, portal, load, children, placeholder, toolbar, footer, autoRefresh, forceInitial = false }: PanelProps<T>) {
  const { begin } = useToast();
  const campusLink = useCampusLink();
  const [data, setData] = useState<T | null>(() => cache.read());
  const currentData = useRef(data);
  const duringRefresh = useRef<Array<(value: T) => T>>([]);
  const [attempt, setAttempt] = useState({ force: forceInitial, manual: false, revision: 0 });
  const [busy, setBusy] = useState(true);
  usePageLoading(busy && !data);
  const refreshing = useRef(true);
  const lastRead = useRef(0);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let active = true;
    const generation = cache.generation();
    const finish = begin("campus-" + title, "正在查询" + title, attempt.manual);
    async function query() {
      try {
        const fetched = await load(attempt.force);
        if (!active || generation !== cache.generation()) return;
        const previous = currentData.current;
        const result = previous && reconcile ? reconcile(previous, fetched) : fetched;
        // A read confirmed after the request started must survive an older inbox response.
        const next = duringRefresh.current.reduce<T>((value, apply) => apply(value), result);
        currentData.current = next;
        cache.write(next);
        setData(next);
        const warning = issue?.(fetched) || fetched.notice;
        setStale(!!warning && result !== fetched);
        if (warning) finish({ kind: "error", message: warning });
        else if (result !== fetched && !issue) finish({ kind: "info", message: title + "部分数据未更新" });
        else finish(attempt.manual ? title + "已更新" : undefined);
      } catch (error) {
        if (!active || generation !== cache.generation()) return;
        const retained = !!currentData.current;
        setStale(retained);
        finish({
          kind: "error", message: campusError(error, "查询失败，请稍后重试") + (retained ? "，已保留上次结果" : ""),
          ...(needsSettings(error) && { action: { label: source === "Mail" ? "检查 MY 账号" : "检查校园网账号", href: source === "Mail" ? "/settings#account-my" : "/settings#account-network" } }),
        });
      } finally {
        if (active) {
          lastRead.current = Date.now();
          refreshing.current = false;
          duringRefresh.current = [];
          setBusy(false);
        }
      }
    }
    // StrictMode 首次挂载时只让仍在显示的面板发起查询。
    queueMicrotask(() => { if (active) void query(); });
    return () => { active = false; finish(); };
  }, [attempt, load, cache, reconcile, issue, begin, title, source]);

  const queryAgain = useCallback((manual: boolean) => {
    refreshing.current = true;
    setBusy(true);
    setAttempt(last => ({ force: true, manual, revision: last.revision + 1 }));
  }, []);
  const refresh = useCallback(() => queryAgain(true), [queryAgain]);

  useEffect(() => source && onRefresh(source, () => {
    refreshing.current = true;
    setBusy(true);
    setAttempt(last => ({ force: false, manual: false, revision: last.revision + 1 }));
  }, true), [source]);

  useEffect(() => {
    if (!autoRefresh) return;
    const check = () => {
      if (!document.hidden && !refreshing.current && Date.now() - lastRead.current >= 60_000 &&
          !document.querySelector("dialog[open]")) queryAgain(false);
    };
    const timer = window.setInterval(check, 300_000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [autoRefresh, queryAgain]);

  const link = <Anchor href={campusLink(portal.href)} target="_blank" rel="noreferrer">
    {portal.label}<ArrowUpRight size={14} aria-hidden="true" />
  </Anchor>;
  const content = data ? children(data, apply => {
    if (!currentData.current) return;
    const updated = apply(currentData.current);
    if (updated !== currentData.current) {
      if (refreshing.current) duringRefresh.current.push(apply);
      currentData.current = updated;
      cache.write(updated);
      setData(updated);
    }
  }, { revision: attempt.revision, revalidate: () => queryAgain(false), busy }) : placeholder;
  return (
    <Panel className="campus-panel" aria-label={title} aria-busy={busy} data-placeholder={busy && !data || undefined}>
      {toolbar ? toolbar(data, refresh, busy) : refreshLabel && <PanelHeading>
        <div className="campus-heading">
          <h3>{title}</h3>
          <div className="campus-checked" role="status">
            {data && Number.isFinite(Date.parse(data.checkedAt))
              ? <>上次查询 <time dateTime={data.checkedAt}>{checkedTime.format(new Date(data.checkedAt))}</time></>
              : busy && "正在刷新…"}
          </div>
        </div>
        <div className="campus-actions">
          {link}
          <IconButton aria-label={refreshLabel} data-tip={refreshLabel} disabled={busy} onClick={refresh}>
            <RefreshCw size={16} className={busy ? "spin" : undefined} aria-hidden="true" />
          </IconButton>
        </div>
      </PanelHeading>}
      {refreshLabel ? content : <div className="campus-compact">
        {content}
        <div className="billing-actions">
          {link}
          <IconButton aria-label={"刷新" + title} data-tip={data ? "上次更新 " + checkedTime.format(new Date(data.checkedAt)) : "刷新"}
            disabled={busy} onClick={refresh}><RefreshCw aria-hidden="true" size={16} className={busy ? "spin" : ""} /></IconButton>
          {stale && <small>上次结果</small>}
        </div>
      </div>}
      {typeof footer === "function" ? footer(refresh, busy) : footer}
    </Panel>
  );
}
