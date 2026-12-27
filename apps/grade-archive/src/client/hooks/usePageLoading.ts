import { createContext, useContext, useLayoutEffect } from "react";

// Only a cold page blocks the handoff. Refreshing an existing snapshot never does.
export const PageReadiness = createContext<(() => () => void) | null>(null);

export function usePageLoading(loading: boolean) {
  const hold = useContext(PageReadiness);
  useLayoutEffect(() => {
    if (loading && hold) return hold();
  }, [hold, loading]);
}
