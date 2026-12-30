import type { SyncProgress } from "./api";

export const APP_REFRESH_EVENT = "bjut:refresh";
export const SYNC_EVENT = "bjut:sync-progress";

export type SyncItem =
  | "Grades"
  | "Rankings"
  | "Timetable"
  | "Exams"
  | "Plan"
  | "Enrolled"
  | "Rooms"
  | "Mail"
  | "Billing"
  | "Devices"
  | "Learning"
  | "Homework"
  | "OnlineExams"
  | "Update";

// A scheduled batch refreshes only successful sources. Account changes can request a full reload.
export type RefreshSource = SyncItem | readonly SyncItem[] | null;
export function onRefresh(item: RefreshSource, reload: () => void, scheduledOnly = false) {
  const items = typeof item === "string" ? [item] : item;
  const listener = (event: Event) => {
    const updated = (event as CustomEvent<SyncProgress>).detail?.updated;
    if (updated ? items?.some((key) => updated.includes(key)) : !scheduledOnly) reload();
  };
  window.addEventListener(APP_REFRESH_EVENT, listener);
  return () => window.removeEventListener(APP_REFRESH_EVENT, listener);
}

export function syncMessage(report: SyncProgress) {
  const { completed, total, failed, running, current, attention } = report;
  if (running) return { kind: "loading", message: "正在同步" + current + " · " + completed + "/" + total } as const;
  if (!failed.length) return { kind: "success", message: total + " 项已同步" } as const;
  if (report.rankingsDenied && failed.length === 1 && failed[0] === "排名") {
    return { kind: "error", message: "教务暂未授权查询排名，1 小时后重试" } as const;
  }
  const missing = failed.length <= 2 ? failed.join("、") : failed[0] + "等 " + failed.length + " 项";
  return { kind: "error", message: missing + (attention ? "需重新验证" : "未同步，1 小时后重试") } as const;
}
