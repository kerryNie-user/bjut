import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";

// Only a cold page blocks the handoff. Refreshing an existing snapshot never does.
export const PageReadiness = createContext<(() => () => void) | null>(null);

export function usePageLoading(loading: boolean) {
  const hold = useContext(PageReadiness);
  useLayoutEffect(() => {
    if (loading && hold) return hold();
  }, [hold, loading]);
}

// Keep quick local reads out of the page transition. Explicit actions stay immediate.
export function useSlowRead(loading: boolean) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!loading) {
      setSlow(false);
      return;
    }
    const timer = setTimeout(() => setSlow(true), 250);
    return () => clearTimeout(timer);
  }, [loading]);
  return loading && slow;
}
