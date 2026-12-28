import "./change-monitor.css";
import { Dialog, PageLink, useToast } from "./ui";
import { useEffect, useState } from "react";
import { z } from "zod";
import { campusRequest, CHANGES_READY } from "../api";
import { useNetworkStatus } from "../hooks/useNetworkStatus";
import { LEARNING_REFRESH_EVENT } from "../learning-status";
import { clientStorage } from "../runtime";
import { APP_REFRESH_EVENT } from "../startup";

const response = z.object({
  busy: z.boolean(),
  items: z.array(
    z.object({
      kind: z.enum(["grade", "correction", "exam", "material"]),
      name: z.string(),
      courseId: z.string().optional(),
      term: z.string().optional(),
      scope: z.enum(["materials", "chapters", "homework"]).optional(),
      removed: z.boolean().optional(),
    }),
  ),
});
type Item = z.infer<typeof response>["items"][number];
const label = (item: Item) => {
  switch (item.kind) {
    case "grade":
      return "已出分";
    case "correction":
      return "成绩已更正";
    case "exam":
      return item.removed ? "考试安排已移除" : "考试安排有变";
    case "material":
      return { homework: "新增作业资料", chapters: "新增章节资料", materials: "新增课件" }[
        item.scope ?? "materials"
      ];
  }
};
export function changeHref(item: Item) {
  if (item.kind === "material") {
    return "/learning?" + new URLSearchParams({ courseId: item.courseId ?? "", scope: item.scope ?? "materials" });
  }
  const query = new URLSearchParams();
  if (item.term) query.set("term", item.term);
  if (!item.removed) query.set("course", item.name);
  return (item.kind === "exam" ? "/exams?" : "/courses?") + query;
}

export function changeSummary(items: Item[]) {
  if (items.length === 1) return items[0]!.name + " " + label(items[0]!);
  const kinds = { grade: "门出分", correction: "门成绩更正", material: "项新资料", exam: "项考试变动" };
  return Object.entries(kinds)
    .flatMap(([kind, text]) => {
      const n = items.filter((row) => row.kind === kind).length;
      return n ? [n + " " + text] : [];
    })
    .join(" · ");
}

function useTrafficAlert() {
  const { notify } = useToast();
  const { state } = useNetworkStatus();
  const alert = state.status === "success" && !state.data.cached ? state.data.trafficMonitor?.alert : undefined;
  useEffect(() => {
    if (!alert) return;
    const show = () => {
      const age = Date.now() - Date.parse(alert.at);
      if (document.hidden || !Number.isFinite(age) || age < -5000 || age > 120000) return;
      const key = "bjut:last-traffic-alert";
      try {
        if (clientStorage().getItem(key) === alert.at) return;
        clientStorage().setItem(key, alert.at);
      } catch {
        /* Storage can be unavailable in a private tab. */
      }
      notify({
        kind: "info",
        message: `本机 ${alert.seconds} 秒已收发 ${alert.mib} MiB`,
        action: { label: "查看", href: "/network" },
      });
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [alert?.at, alert?.seconds, alert?.mib, notify]);
}

export function ChangeMonitor() {
  const { notify } = useToast();
  const [details, setDetails] = useState<Item[]>([]);
  useTrafficAlert();
  useEffect(() => {
    let disposed = false;
    let running = false;
    let timer: number;
    let ready: Item[] = [];
    const schedule = (delay = 2000) => {
      if (disposed) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(poll, delay);
    };
    const stale = () => document.hidden || !!document.querySelector("dialog[open]");
    // The service claims a batch atomically. A hidden tab must never consume it.
    async function poll() {
      if (running || disposed) return;
      if (stale()) {
        if (!document.hidden) schedule();
        return;
      }
      running = true;
      let delay = 45000;
      try {
        if (!ready.length) {
          const result = await campusRequest("/api/changes/take", {}, response);
          if (result.busy) {
            delay = 3000;
            return;
          }
          ready = result.items;
        }
        if (disposed || !ready.length) return;
        if (stale()) {
          delay = 2000;
          return;
        }
        const items = ready;
        ready = [];
        notify({
          kind: "info",
          message: changeSummary(items),
          action:
            items.length === 1
              ? { label: "查看", href: changeHref(items[0]!) }
              : { label: "查看", run: () => setDetails(items) },
        });
        window.dispatchEvent(new Event(APP_REFRESH_EVENT));
      } catch {
        /* A local restart must not interrupt other pages. */
      } finally {
        running = false;
        schedule(delay);
      }
    }
    const onSync = () => schedule();
    const events = [APP_REFRESH_EVENT, LEARNING_REFRESH_EVENT, CHANGES_READY];
    for (const name of events) window.addEventListener(name, onSync);
    document.addEventListener("visibilitychange", onSync);
    schedule();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, onSync);
      document.removeEventListener("visibilitychange", onSync);
    };
  }, [notify]);
  if (!details.length) return null;
  const close = () => setDetails([]);
  return (
    <Dialog title="本次更新" close={close}>
      <div className="change-links">
        {details.map((item, index) => (
          <PageLink href={changeHref(item)} key={index} onClick={close}>
            <span>{item.name}</span>
            <small>{label(item)}</small>
          </PageLink>
        ))}
      </div>
    </Dialog>
  );
}
