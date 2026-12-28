import { useCallback, useEffect, useRef, useState } from "react";
import type { PageCache } from "../page-cache";

// Keep the last valid snapshot when a request fails. The key includes the account/term
// so a late reply cannot be painted into, or cached under, a different selection.
export function useCachedResource<T>(
  cache: PageCache<T>,
  key: string,
  load: (force: boolean) => Promise<T>,
  enabled = true,
) {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [version, setVersion] = useState({ key, number: 0 });
  const [state, setState] = useState(() => ({ key, data: cache.read(key), loading: enabled, error: "" }));
  const reload = useCallback(() => setVersion((v) => ({ key, number: v.number + 1 })), [key]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState((prev) => ({ key, data: prev.key === key ? prev.data : cache.read(key), loading: true, error: "" }));
    const run = async () => {
      try {
        const next = await loadRef.current(version.key === key && version.number > 0);
        if (!active) return;
        cache.write(next, key);
        setState({ key, data: next, loading: false, error: "" });
      } catch (cause) {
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
    };
  }, [cache, key, enabled, version]);
  return { ...(state.key === key ? state : { key, data: cache.read(key), loading: enabled, error: "" }), reload };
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
