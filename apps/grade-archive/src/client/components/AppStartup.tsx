import { useEffect, useRef } from "react";

import { APP_REFRESH_EVENT, runStartupCheck } from "../startup";
import { useToast } from "./ToastProvider";

export function AppStartup() {
  const started = useRef(false);
  const { notify } = useToast();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void runStartupCheck().then(
      (result) => notify({ kind: "success", message: `联网与成绩检查完成，已读取 ${result.fetchedCount} 门课程` }),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        notify({ kind: "error", message });
      },
    ).finally(() => window.dispatchEvent(new Event(APP_REFRESH_EVENT)));
  }, [notify]);

  return null;
}
