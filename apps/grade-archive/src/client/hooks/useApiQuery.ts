import { useOptionalToast } from "../components/ui";
import { usePageLoading } from "./usePageLoading";
import { useCallback, useEffect, useState } from "react";

import type { PageCache } from "../page-cache";
import { onRefresh, type RefreshSource } from "../startup";

export type QueryState<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: Error }
  | { readonly status: "success"; readonly data: T };

export function useApiQuery<T>(loader: (signal: AbortSignal) => Promise<T>, cache?: PageCache<T>, label?: string, source: RefreshSource = "Grades") {
  const toast = useOptionalToast();
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<QueryState<T>>(() => {
    const data = cache?.read();
    return data == null ? { status: "loading" } : { status: "success", data };
  });
  usePageLoading(state.status === "loading");
  const reload = useCallback(() => setVersion((current) => current + 1), []);

  useEffect(() => onRefresh(source, reload), [source, reload]);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState((current) => current.status === "success" ? current : { status: "loading" });
    const finish = label && toast ? toast.begin("query:" + label, "正在读取" + label, false) : undefined;
    loader(controller.signal).then(
      (data) => {
        if (!active) return;
        finish?.();
        cache?.write(data);
        setState({ status: "success", data });
      },
      (error: unknown) => {
        if (active) finish?.({ kind: "error", message: error instanceof Error ? error.message : label + "读取失败" });
        if (active) setState((current) => current.status === "success" ? current : {
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        });
      },
    );
    return () => { active = false; controller.abort(); finish?.(); };
  }, [loader, version, cache, toast, label]);

  return { state, reload };
}
