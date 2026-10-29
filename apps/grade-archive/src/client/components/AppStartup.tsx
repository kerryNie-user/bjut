import { useEffect, useRef } from "react";

import { APP_REFRESH_EVENT, runStartupCheck } from "../startup";
import { useToast } from "./ToastProvider";

export function AppStartup() {
  const started = useRef(false);
  const { notify } = useToast();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void runStartupCheck().catch(() => {}).finally(() => window.dispatchEvent(new Event(APP_REFRESH_EVENT)));
  }, [notify]);

  return null;
}
