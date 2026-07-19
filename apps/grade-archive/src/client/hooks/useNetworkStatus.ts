import { useEffect } from "react";

import { getNetworkStatus } from "../api";
import { useApiQuery } from "./useApiQuery";

const retryDelay = 5_000;

export function useNetworkStatus() {
  const query = useApiQuery(getNetworkStatus);

  useEffect(() => {
    if (query.state.status === "success" && query.state.data.state === "online") return;
    const timer = window.setTimeout(query.reload, retryDelay);
    return () => window.clearTimeout(timer);
  }, [query.state, query.reload]);

  return query;
}
