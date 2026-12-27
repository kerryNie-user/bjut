import { PageLink } from "./PageLink";
import { usePageLoading } from "../hooks/usePageLoading";
import { AlertTriangle, ArrowUpRight, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { useToast } from "./ToastProvider";
import type { PageCache } from "../page-cache";
import { ApiError } from "../api";
import "../campus.css";

interface PanelProps<T> {
  title: string;
  cache: PageCache<T>;
  reconcile?: (previous: T, incoming: T) => T;
  refreshLabel?: string;
  portal: { href: string; label: string };
  load: (refresh?: boolean) => Promise<T>;
  placeholder?: ReactNode;
  children: (data: T, update: (apply: (current: T) => T) => void) => ReactNode;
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

export function CampusPanel<T extends { checkedAt: string }>({ title, cache, reconcile, refreshLabel, portal, load, children, placeholder }: PanelProps<T>) {
  const { notify } = useToast();
  const [data, setData] = useState<T | null>(() => cache.read());
  const currentData = useRef(data);
  const duringRefresh = useRef<Array<(value: T) => T>>([]);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  usePageLoading(busy && !data);
  const refreshing = useRef(true);
  const [failure, setFailure] = useState<{ message: string; settings: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    async function query() {
      try {
        const fetched = await load(attempt > 0);
        if (!active) return;
        const previous = currentData.current;
        const result = previous && reconcile ? reconcile(previous, fetched) : fetched;
        // A read confirmed after the request started must survive an older inbox response.
        const next = duringRefresh.current.reduce<T>((value, apply) => apply(value), result);
        currentData.current = next;
        cache.write(next);
        setData(next);
        setFailure(null);
        if (result !== fetched) notify({ kind: "info", message: title + "部分数据未更新，已保留上次结果" });
        else if (attempt) notify({ kind: "success", message: title + "已更新" });
      } catch (error) {
        if (!active) return;
        const settings = needsSettings(error);
        const message = campusError(error, "查询失败，请稍后重试。");
        if (!currentData.current) setFailure({ message, settings });
        else notify({
          kind: "error", message: message + "，已保留上次结果",
          ...(settings && { action: { label: "检查教务凭据", href: "/settings" } }),
        });
      } finally {
        if (active) {
          refreshing.current = false;
          duringRefresh.current = [];
          setBusy(false);
        }
      }
    }
    // StrictMode 首次挂载时只让仍在显示的面板发起查询。
    queueMicrotask(() => { if (active) void query(); });
    return () => { active = false; };
  }, [attempt, load, cache, reconcile, notify, title]);

  function refresh() {
    refreshing.current = true;
    setBusy(true);
    setFailure(null);
    setAttempt(n => n + 1);
  }

  const link = <a href={portal.href} target="_blank" rel="noreferrer">
    {portal.label}<ArrowUpRight size={14} aria-hidden="true" />
  </a>;
  const content = data ? children(data, apply => {
    if (!currentData.current) return;
    const updated = apply(currentData.current);
    if (updated !== currentData.current) {
      if (refreshing.current) duringRefresh.current.push(apply);
      currentData.current = updated;
      cache.write(updated);
      setData(updated);
    }
  }) : placeholder;
  return (
    <section className="panel campus-panel" aria-label={title} aria-busy={busy} data-placeholder={busy && !data || undefined}>
      {refreshLabel && <header className="panel-heading">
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
          <button type="button" className="icon-button" aria-label={refreshLabel} data-tip={refreshLabel} disabled={busy} onClick={refresh}>
            <RefreshCw size={16} className={busy ? "spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      </header>}
      {!placeholder && !data && busy && <p role="status" className="campus-loading">正在查询{title}…</p>}
      {refreshLabel ? content : <div className="campus-compact">{content}{link}</div>}
      {failure && <div className="error-state" role="alert">
        <AlertTriangle size={16} aria-hidden="true" /><span>{failure.message}</span>{failure.settings && <PageLink href="/settings">检查教务凭据</PageLink>}
      </div>}
    </section>
  );
}
