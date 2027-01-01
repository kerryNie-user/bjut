import { onRefresh, type SyncItem } from "../startup";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useOptionalToast } from "../components/ui";
import type { PageCache } from "../page-cache";

// Keep the last valid snapshot when a request fails. The key includes the account/term
// so a late reply cannot be painted into, or cached under, a different selection.
export function useCachedResource<T>(
  cache: PageCache<T>,
  key: string,
  load: (force: boolean, synced: boolean) => Promise<T>,
  enabled = true,
  notice?: string | { label: string; success: string; staleError: string },
  item?: SyncItem,
) {
  const toast = useOptionalToast();
  const label = typeof notice === "string" ? notice : notice?.label;
  const success = typeof notice === "string" ? notice + "已更新" : notice?.success;
  const staleError = typeof notice === "object" ? notice.staleError : undefined;
  const loadRef = useRef(load);
  loadRef.current = load;
  type Trigger = "initial" | "manual" | "background" | "sync";
  const [version, setVersion] = useState({ key, trigger: "initial" as Trigger });
  const [state, setState] = useState(() => ({ key, data: cache.read(key), loading: enabled, error: "" }));
  const next = useCallback((trigger: Trigger) => setVersion({ key, trigger }), [key]);
  const reload = useCallback(() => next("manual"), [next]);
  const refresh = useCallback(() => next("background"), [next]);
  useEffect(() => item && enabled ? onRefresh(item, () => next("sync"), true) : undefined, [enabled, item, next]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const generation = cache.generation();
    const trigger = version.key === key ? version.trigger : "initial";
    const manual = trigger === "manual";
    const finish = label && toast ? toast.begin("query:" + label + ":" + key, "正在查询" + label, manual) : undefined;
    const snapshot = state.key === key ? state.data : cache.read(key);
    setState({ key, data: snapshot, loading: true, error: "" });
    const run = async () => {
      try {
        const next = await loadRef.current(manual || trigger === "background", trigger === "sync");
        if (!active || generation !== cache.generation()) return;
        finish?.(manual ? success : undefined);
        cache.write(next, key);
        setState({ key, data: next, loading: false, error: "" });
      } catch (cause) {
        if (!active || generation !== cache.generation()) return;
        const error = cause instanceof Error ? cause.message : "读取失败，请重试";
        // A fast request can finish before React paints the loading state.
        finish?.({ kind: "error", message: snapshot != null && staleError ? staleError : error });
        setState({ key, data: snapshot, loading: false, error });
      }
    };
    void Promise.resolve().then(() => {
      if (active) void run();
    });
    return () => {
      active = false;
      finish?.();
    };
  }, [cache, key, enabled, version, toast, label, success, staleError]);
  return { ...(state.key === key ? state : { key, data: cache.read(key), loading: enabled, error: "" }), reload, refresh };
}

function watchClock(refresh: () => void) {
  let timer: number;
  function schedule() {
    timer = window.setTimeout(() => {
      schedule();
      refresh();
    }, 30_000 - Date.now() % 30_000);
  }
  schedule();
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", refresh);
  };
}

// 过渡中快速返回可能复用原页面，渲染时也要重新读取时钟。
const currentSecond = () => Math.floor(Date.now() / 1000);
export function useClock() {
  const seconds = useSyncExternalStore(watchClock, currentSecond);
  return useMemo(() => new Date(seconds * 1000), [seconds]);
}
