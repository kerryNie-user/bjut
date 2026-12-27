import { usePageLoading } from "./usePageLoading";
import { useCallback, useEffect, useState } from "react";

import type { PageCache } from "../page-cache";
import { APP_REFRESH_EVENT } from "../startup";

export type QueryState<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: Error }
  | { readonly status: "success"; readonly data: T };

export function useApiQuery<T>(loader: () => Promise<T>, cache?: PageCache<T>) {
  const [version, setVersion] = useState(0);
  const [state, setState] = useState<QueryState<T>>(() => {
    const data = cache?.read();
    return data == null ? { status: "loading" } : { status: "success", data };
  });
  usePageLoading(state.status === "loading");
  const reload = useCallback(() => setVersion((current) => current + 1), []);

  useEffect(() => {
    window.addEventListener(APP_REFRESH_EVENT, reload);
    return () => window.removeEventListener(APP_REFRESH_EVENT, reload);
  }, [reload]);

  useEffect(() => {
    let active = true;
    setState((current) => current.status === "success" ? current : { status: "loading" });
    loader().then(
      (data) => {
        if (!active) return;
        cache?.write(data);
        setState({ status: "success", data });
      },
      (error: unknown) => {
        if (active) setState((current) => current.status === "success" ? current : {
          status: "error",
          error: error instanceof Error ? error : new Error(String(error)),
        });
      },
    );
    return () => { active = false; };
  }, [loader, version, cache]);

  return { state, reload };
}
