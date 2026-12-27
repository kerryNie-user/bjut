import { useEffect, useRef } from "react";

import { APP_REFRESH_EVENT, runStartupCheck } from "../startup";

export function AppStartup() {
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void runStartupCheck().catch(() => {}).finally(() => window.dispatchEvent(new Event(APP_REFRESH_EVENT)));
  }, []);

  return null;
}
