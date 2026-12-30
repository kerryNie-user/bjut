import { useEffect, useMemo, useState } from "react";
import { shanghaiDate } from "../../domain/timetable";
import { agendaTerm, classAgenda, examTimeline } from "../../domain/agenda";
import { taskListSchema, type TaskKind } from "../../domain/learning-tasks";
import { getExams, getTimetable, snapshots, campusRequest } from "../api";
import { pageCache } from "../page-cache";
import { onRefresh } from "../startup";
import { useCachedResource } from "./useCachedResource";
import { useOptionalLearningStatus } from "./useLearningStatus";

const tasksCache = pageCache("tasks", taskListSchema, "learning");
const refreshed = new Map<string, number>();
const pending = new Map<string, Promise<ReturnType<typeof taskListSchema.parse>>>();
export function useLearningTasks(kind: TaskKind, enabled = true) {
  const status = useOptionalLearningStatus()?.status;
  const key = (status?.libraryId ?? "") + ":" + kind;
  const allowed = !!(status?.loggedIn && status.libraryId);
  const connected = allowed && !status?.busy;
  const resource = useCachedResource(
    tasksCache,
    key,
    async (force, synced) => {
      const cached = tasksCache.read(key);
      // Saved task rows appear immediately. A new page still repopulates the server's
      // short-lived redirect map, which is intentionally not stored in the browser.
      if (!force && !synced && cached && Date.now() - (refreshed.get(key) ?? 0) < 60000) return cached;
      const existing = pending.get(key);
      if (existing) return existing;
      const request = campusRequest("/api/learning/tasks", synced ? { kind, cached:true } : { kind }, taskListSchema)
        .then((data) => {
          refreshed.set(key, Date.now());
          return data;
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    },
    connected && enabled,
    kind === "work" ? "学习通作业" : "学习通考试",
    kind === "work" ? "Homework" : "OnlineExams",
  );
  useEffect(() => {
    if (!enabled || !connected) return;
    const refresh = () => {
      if (document.visibilityState === "visible") resource.refresh();
    };
    const timer = setInterval(refresh, 5 * 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [connected, enabled, resource.refresh]);
  return { ...resource, allowed };
}

// The dashboard and timetable read the same snapshots as the full schedule pages.
function useSchedulePreview(
  kind: "exams",
  term?: string,
  active?: boolean,
): ReturnType<typeof snapshots.exams.read>;
function useSchedulePreview(
  kind: "timetable",
  term?: string,
  active?: boolean,
): ReturnType<typeof snapshots.timetable.read>;
function useSchedulePreview(kind: "exams" | "timetable", term?: string, active = true) {
  const cache = snapshots[kind];
  const [record, setRecord] = useState(() => ({ term, data: cache.read(term) }));
  useEffect(() => {
    if (!active) return;
    let alive = true,
      busy = false;
    const read = async () => {
      if (kind === "exams") {
        const data = await getExams(term);
        if (alive && data.checkedAt) {
          snapshots.exams.write(data, term);
          if (data.termCode) snapshots.exams.write(data, data.termCode);
          setRecord({ term, data });
        }
      } else {
        const data = await getTimetable(term);
        if (alive && data.snapshot) {
          snapshots.timetable.write(data, term);
          snapshots.timetable.write(data, data.snapshot.term.code);
          setRecord({ term, data });
        }
      }
    };
    const refresh = async () => {
      if (busy || !alive || document.visibilityState === "hidden") return;
      busy = true;
      try {
        await read();
      } catch {
        /* Keep the last successful schedule. */
      } finally {
        busy = false;
      }
    };
    void Promise.resolve().then(refresh);
    const timer = setInterval(refresh, 300000);
    const unsubscribe = onRefresh(kind === "exams" ? "Exams" : "Timetable", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, kind, term]);
  return record.term === term ? record.data : cache.read(term);
}
// 只补读正在授课的学期，不能把下一学期的第一节课当作近期安排。
export function useClassAgenda(enabled: boolean, now: Date) {
  const view = useSchedulePreview("timetable", undefined, enabled);
  const term = enabled ? agendaTerm(view?.terms.length ? view.terms : view?.snapshot ? [view.snapshot.term] : [], shanghaiDate(now)) : undefined;
  const other = useSchedulePreview("timetable", term, !!term && term !== view?.snapshot?.term.code);
  const calendar = view?.snapshot?.term.code === term ? view?.snapshot : other?.snapshot;
  return useMemo(() => {
    const { today, next } = classAgenda(term && calendar?.term.code === term ? [calendar] : [], now);
    const hasLessons = !!next || today.some(item => item.end == null || item.end > now.valueOf());
    return { today, next, hasLessons, term };
  }, [calendar, term, now]);
}

export function useExamPreview(active = true, term?: string) {
  const school = useSchedulePreview("exams", term, active);
  const tasks = useLearningTasks("exam", active);
  const official = !term || term === school?.termCode ? school?.exams : null;
  return active ? examTimeline(official ?? [], tasks.data?.items ?? [], school?.termCode) : [];
}
