import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";

// Cold views may use the short pre-paint window. Cached views do not wait.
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
