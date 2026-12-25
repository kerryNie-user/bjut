import { AlertTriangle, ArrowUpRight, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { ApiError } from "../api";
import "../campus.css";

interface PanelProps<T> {
  title: string;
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

export function CampusPanel<T extends { checkedAt: string }>({ title, refreshLabel, portal, load, children, placeholder }: PanelProps<T>) {
  const [data, setData] = useState<T | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(true);
  const [failure, setFailure] = useState<{ message: string; settings: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    async function query() {
      try {
        const next = await load(attempt > 0);
        if (active) setData(next);
      } catch (error) {
        if (!active) return;
        const settings = needsSettings(error);
        if (settings) setData(null);
        setFailure({ message: campusError(error, "查询失败，请稍后重试。"), settings });
      } finally {
        if (active) setBusy(false);
      }
    }
    // StrictMode 首次挂载时只让仍在显示的面板发起查询。
    queueMicrotask(() => { if (active) void query(); });
    return () => { active = false; };
  }, [attempt, load]);

  function refresh() {
    setBusy(true);
    setFailure(null);
    setAttempt(n => n + 1);
  }

  const link = <a href={portal.href} target="_blank" rel="noreferrer">
    {portal.label}<ArrowUpRight size={14} aria-hidden="true" />
  </a>;
  const content = data ? children(data, apply => setData(current => current && apply(current))) : placeholder;
  return (
    <section className="panel campus-panel" aria-label={title} aria-busy={busy}>
      {refreshLabel && <header className="panel-heading">
        <div className="campus-heading">
          <h3>{title}</h3>
          <div className="campus-checked" role="status">
            {busy ? "正在刷新…" : data && Number.isFinite(Date.parse(data.checkedAt)) &&
              <>上次查询 <time dateTime={data.checkedAt}>{checkedTime.format(new Date(data.checkedAt))}</time></>}
          </div>
        </div>
        <div className="campus-actions">
          {link}
          <button type="button" className="icon-button" aria-label={refreshLabel} data-tip={refreshLabel} disabled={busy} onClick={refresh}>
            <RefreshCw size={16} className={busy ? "spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      </header>}
      {failure && refreshLabel && <div className="error-banner" role="alert">
        <AlertTriangle size={16} aria-hidden="true" />
        <span>{data && "刷新失败，当前显示上次查询结果。"}{failure.message}</span>
        {failure.settings && <a href="/settings">检查教务凭据</a>}
      </div>}
      {!placeholder && !data && busy && <p role="status" className="campus-loading">正在查询{title}…</p>}
      {refreshLabel ? content : <div className="campus-compact">{content}{link}</div>}
      {failure && !refreshLabel && <div className="error-banner" role="alert">
        {failure.message}{failure.settings && <a href="/settings">检查教务凭据</a>}
      </div>}
    </section>
  );
}
