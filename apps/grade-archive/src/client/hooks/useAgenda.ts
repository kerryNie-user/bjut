import { useEffect, useMemo, useState } from "react";
import { shanghaiDate, type TimetableView } from "../../domain/timetable";
import { agendaTerms, classAgenda, examTimeline } from "../../domain/agenda";
import { taskListSchema, type TaskKind } from "../../domain/learning-tasks";
import { getExams, getTimetable, snapshots, syncExams, syncTimetable, campusRequest } from "../api";
import { pageCache } from "../page-cache";
import { startupReady, APP_REFRESH_EVENT } from "../startup";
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
    async (force) => {
      const cached = tasksCache.read(key);
      // Saved task rows appear immediately. A new page still repopulates the server's
      // short-lived redirect map, which is intentionally not stored in the browser.
      if (!force && cached && Date.now() - (refreshed.get(key) ?? 0) < 60000) return cached;
      const existing = pending.get(key);
      if (existing) return existing;
      const request = campusRequest("/api/learning/tasks", { kind }, taskListSchema)
        .then((data) => {
          refreshed.set(key, Date.now());
          return data;
        })
        .finally(() => pending.delete(key));
      pending.set(key, request);
      return request;
    },
    connected && enabled,
  );
  useEffect(() => {
    if (!enabled || !connected) return;
    const refresh = () => {
      if (document.visibilityState === "visible") resource.reload();
    };
    const timer = setInterval(refresh, 5 * 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [connected, enabled, resource.reload]);
  return { ...resource, allowed };
}

// The dashboard and timetable read the same snapshots as the full schedule pages.
export function useSchedulePreview(
  kind: "exams",
  term?: string,
  active?: boolean,
): ReturnType<typeof snapshots.exams.read>;
export function useSchedulePreview(
  kind: "timetable",
  term?: string,
  active?: boolean,
): ReturnType<typeof snapshots.timetable.read>;
export function useSchedulePreview(kind: "exams" | "timetable", term?: string, active = true) {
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
        await startupReady;
        if (!alive || !snapshots.settings.read()?.hasPassword) return;
        await (kind === "exams" ? syncExams : syncTimetable)(term, { automatic: true });
        if (alive) await read();
      } catch {
        /* Keep the last successful schedule. */
      } finally {
        busy = false;
      }
    };
    void Promise.resolve().then(refresh);
    const timer = setInterval(refresh, 300000);
    window.addEventListener(APP_REFRESH_EVENT, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener(APP_REFRESH_EVENT, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, kind, term]);
  return record.term === term ? record.data : cache.read(term);
}
// Read adjacent semesters from the local service, without launching another
// remote sync or changing the semester selected by the user.
export function useClassAgenda(view: TimetableView | null, now: Date) {
  const date = shanghaiDate(now);
  const codes = useMemo(
    () => agendaTerms(view?.terms ?? [], date).filter((code) => code !== view?.snapshot?.term.code),
    [view, date],
  );
  const cache = snapshots.timetable;
  const cached = useMemo(
    () => codes.map((code) => cache.read(code)?.snapshot).filter((snapshot) => snapshot != null),
    [cache, codes],
  );
  const [extra, setExtra] = useState({ codes, values: cached });
  useEffect(() => {
    if (!codes.length) return;
    let active = true;
    void Promise.all(
      codes.map(async (code) => {
        const prior = cached.find((item) => item.term.code === code);
        try {
          const value = await getTimetable(code);
          if (active && value.snapshot?.term.code === code) {
            cache.write(value, code);
            return value.snapshot;
          }
        } catch {
          /* Offline calendars keep their previous data. */
        }
        return prior;
      }),
    ).then((results) => {
      if (active) setExtra({ codes, values: results.filter((snapshot) => snapshot != null) });
    });
    return () => {
      active = false;
    };
  }, [cache, codes, cached]);
  const others = extra.codes === codes ? extra.values : cached;
  return useMemo(() => {
    const all = view?.snapshot ? [view.snapshot, ...others] : others;
    return { ...classAgenda(all, now), hasCalendar: all.some((item) => !!item.term.startDate) };
  }, [view, others, now]);
}

export function useExamPreview(active = true, term?: string) {
  const school = useSchedulePreview("exams", term, active);
  const tasks = useLearningTasks("exam", active);
  return active ? examTimeline(school?.exams ?? [], tasks.data?.items ?? [], school?.termCode) : [];
}
