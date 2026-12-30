import { onRefresh, type SyncItem } from "../startup";
import { useCallback, useEffect, useRef, useState } from "react";
import { useOptionalToast } from "../components/ui";
import type { PageCache } from "../page-cache";

// Keep the last valid snapshot when a request fails. The key includes the account/term
// so a late reply cannot be painted into, or cached under, a different selection.
export function useCachedResource<T>(
  cache: PageCache<T>,
  key: string,
  load: (force: boolean, synced: boolean) => Promise<T>,
  enabled = true,
  label?: string,
  item?: SyncItem,
) {
  const toast = useOptionalToast();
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
    setState((prev) => ({ key, data: prev.key === key ? prev.data : cache.read(key), loading: true, error: "" }));
    const run = async () => {
      try {
        const next = await loadRef.current(manual || trigger === "background", trigger === "sync");
        if (!active || generation !== cache.generation()) return;
        finish?.(manual ? label + "已更新" : undefined);
        cache.write(next, key);
        setState({ key, data: next, loading: false, error: "" });
      } catch (cause) {
        if (active) finish?.({ kind: "error", message: cause instanceof Error ? cause.message : label + "查询失败" });
        if (active)
          setState((prev) => ({
            ...prev,
            loading: false,
            error: cause instanceof Error ? cause.message : "读取失败，请重试",
          }));
      }
    };
    void Promise.resolve().then(() => {
      if (active) void run();
    });
    return () => {
      active = false;
      finish?.();
    };
  }, [cache, key, enabled, version, toast, label]);
  return { ...(state.key === key ? state : { key, data: cache.read(key), loading: enabled, error: "" }), reload, refresh };
}

export function useClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const refresh = () => setNow(new Date());
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);
  return now;
}
