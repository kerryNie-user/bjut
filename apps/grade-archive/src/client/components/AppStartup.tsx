import { useEffect } from "react";
import { getSyncProgress, type SyncProgress } from "../api";
import { APP_REFRESH_EVENT, SYNC_EVENT, syncMessage } from "../startup";
import { useToast } from "./ui";
import { example } from "../runtime";

export function AppStartup() {
  const { notify, dismissOperation } = useToast();
  useEffect(() => {
    let sequence = 0;
    let timer: number;
    let previous: string | undefined;
    let manual: string | undefined;
    let watching = false;
    let offline = false;
    const display = (r: SyncProgress) => {
      const signature = [r.id, r.running, r.completed, r.current].join("/");
      if (signature === previous) return;
      const first = previous === undefined;
      previous = signature;
      if (!r.id) {
        if (watching) dismissOperation("all-sync");
        watching = false;
        return;
      }
      const recent = Date.now() - r.finished * 1000 < 60_000;
      const requested = manual === r.id;
      // A scheduled refresh still updates every view. Only surface a new
      // failure, not routine progress or a result left over from a reload.
      const newFailure = !first && recent && !r.running && r.failed.length > 0;
      if ((requested && (r.running || recent)) || newFailure) {
        notify({ operation: "all-sync", foreground: true, ...syncMessage(r) });
      } else if (watching && manual) {
        dismissOperation("all-sync");
      }
      if (!requested || !r.running) manual = undefined;
      // A whole batch may start and finish while the tab is hidden.
      // Always catch up on changed data, even when its notification has expired.
      if (!r.running && (!first || recent)) {
        window.dispatchEvent(new CustomEvent(APP_REFRESH_EVENT, { detail: r }));
      }
      watching = r.running;
    };
    const check = async (event?: Event) => {
      window.clearTimeout(timer);
      if (example || document.hidden) return;
      const id = ++sequence;
      try {
        const status = await getSyncProgress(event?.type === SYNC_EVENT);
        if (id === sequence) {
          offline = false;
          display(status);
        }
      } catch {
        if (id === sequence && watching && !offline) {
          offline = true;
          if (manual) notify({ operation: "all-sync", kind: "error", message: "暂时无法获取同步进度" });
          previous = "";
        }
      } finally {
        if (id === sequence) timer = window.setTimeout(check, watching && !offline ? 850 : 12_000);
      }
    };
    const started = (event: Event) => {
      const report = (event as CustomEvent<SyncProgress>).detail;
      if (report) {
        manual = report.id;
        previous = undefined;
        display(report);
      }
      void check(event);
    };
    void check();
    window.addEventListener(SYNC_EVENT, started);
    document.addEventListener("visibilitychange", check);
    return () => {
      ++sequence;
      window.clearTimeout(timer);
      if (watching) dismissOperation("all-sync");
      window.removeEventListener(SYNC_EVENT, started);
      document.removeEventListener("visibilitychange", check);
    };
  }, [notify, dismissOperation]);
  return null;
}
