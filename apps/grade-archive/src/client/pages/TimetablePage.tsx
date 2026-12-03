import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  lessonLanes,
  shanghaiDate,
  teachingWeek,
  weekDate,
  type Lesson,
  type TimetableView,
  type Period,
} from "../../domain/timetable.js";
import { getTimetable, syncTimetable } from "../api";
import "../timetable.css";

const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
function timestamp(value: string) {
  return new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}
function tone(value: string) {
  let n = 0;
  for (const c of value) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n % 360;
}
function LessonContent({
  lesson,
  periods,
}: {
  lesson: Lesson;
  periods: Period[];
}) {
  const first = periods.find(
    (p) => p.campusId === lesson.campusId && p.period === lesson.startPeriod,
  );
  const last = periods.find(
    (p) => p.campusId === lesson.campusId && p.period === lesson.endPeriod,
  );
  return (
    <>
      <strong>{lesson.name}</strong>
      <span>{lesson.location || "教室待定"}</span>
      <span>{lesson.teacher || "教师待定"}</span>
      <small>
        {lesson.startPeriod}-{lesson.endPeriod} 节
        {first && last ? ` · ${first.startTime}-${last.endTime}` : ""}
      </small>
      <small>{lesson.weekText}</small>
      {lesson.note ? <small>{lesson.note}</small> : null}
    </>
  );
}
export function TimetablePage() {
  const [data, setData] = useState<TimetableView | null>(null);
  const [term, setTerm] = useState("");
  const [weekOverride, setWeek] = useState<number | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState(
    () => ((new Date(`${shanghaiDate()}T00:00:00Z`).getUTCDay() + 6) % 7) + 1,
  );
  const requestNumber = useRef(0);
  const busy = useRef(new Set<string>());
  const report = useCallback((_error: unknown) => {
    window.dispatchEvent(new CustomEvent('bjut:academic-status', {detail:'failed'}));
  }, []);
  useEffect(() => {
    const clock = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(clock);
  }, []);
  useEffect(() => {
    let active = true;
    const id = ++requestNumber.current;
    setLoading(true);
    setSyncing(busy.current.has(term));
    setFailed(false);
    const read = async () => {
      const result = await getTimetable(term || undefined);
      if (active && id === requestNumber.current) setData(result);
    };
    const refresh = async () => {
      if (
        !active ||
        busy.current.has(term) ||
        document.visibilityState === "hidden"
      )
        return;
      busy.current.add(term);
      setSyncing(true);
      try {
        await syncTimetable(term || undefined, { automatic: true });
        await read();
      } catch (error) {
        if (active) report(error);
      } finally {
        busy.current.delete(term);
        if (active) setSyncing(false);
      }
    };
    void read()
      .catch((error) => {
        if (active) {
          report(error);
          setFailed(true);
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
          void refresh();
        }
      });
    const timer = setInterval(() => void refresh(), 300000);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [term, report]);

  const snapshot = data?.snapshot;
  const activeTerm = term || data?.currentTerm || data?.terms[0]?.code || "";
  const selected = data?.terms.find((t) => t.code === activeTerm);
  const currentWeek = snapshot?.term.startDate
    ? teachingWeek(snapshot.term.startDate, now)
    : 1;
  const weeks = [...new Set(snapshot?.lessons.filter((l) => l.day !== null)
    .flatMap((l) => l.weeks).filter((w) => Number.isInteger(w) && w > 0) ?? [])].sort((a, b) => a - b);
  const desiredWeek = weekOverride ?? (activeTerm === data?.currentTerm ? currentWeek : 1);
  const week = weeks.find((w) => w >= desiredWeek) ?? weeks.at(-1) ?? 1;
  const weekIndex = weeks.indexOf(week);
  const lessons =
    snapshot?.lessons.filter((l) => l.day !== null && l.weeks.includes(week)) ??
    [];
  const unscheduled = snapshot?.lessons.filter((l) => l.day === null) ?? [];
  const maxPeriod = Math.max(
    1,
    ...(snapshot?.periods.map((p) => p.period) ?? []),
    ...(snapshot?.lessons.map((l) => l.endPeriod ?? 0) ?? []),
  );
  const today = shanghaiDate(now);
  const dateFor = (d: number) =>
    snapshot?.term.startDate
      ? weekDate(snapshot.term.startDate, week, d)
      : null;
  async function manualSync() {
    if (busy.current.has(term)) return;
    busy.current.add(term);
    setSyncing(true);
    const id = requestNumber.current;
    try {
      await syncTimetable(term || undefined);
      const result = await getTimetable(term || undefined);
      if (id === requestNumber.current) {
        setData(result);
        setFailed(false);
      }
      window.dispatchEvent(new CustomEvent('bjut:academic-status', {detail:'succeeded'}));
    } catch (error) {
      report(error);
    } finally {
      busy.current.delete(term);
      if (id === requestNumber.current) setSyncing(false);
    }
  }
  function selectTerm(value: string) {
    setTerm(value);
    setWeek(null);
    setData(null);
  }
  return (
    <section className="timetable-page" aria-label="课表">
      <div className="tt-toolbar">
        <label className="tt-term">
          <CalendarDays size={17} />
          <select
            aria-label="学期"
            value={activeTerm}
            onChange={(e) => selectTerm(e.target.value)}
          >
            {!data?.terms.length ? (
              <option value="">当前学期</option>
            ) : (
              data.terms.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.year}-{t.year + 1} · 第 {t.semester} 学期
                </option>
              ))
            )}
          </select>
        </label>
        <div className="tt-week-controls">
          <button
            type="button"
            title="上一周"
            aria-label="上一周"
            disabled={weekIndex <= 0}
            onClick={() => setWeek(weeks[weekIndex - 1] ?? null)}
          >
            <ChevronLeft size={17} />
          </button>
          <select
            aria-label="教学周"
            value={weeks.length ? week : ""}
            disabled={!weeks.length}
            onChange={(e) => setWeek(Number(e.target.value))}
          >
            {!weeks.length ? <option value="">暂无排课周</option> : null}
            {weeks.map((i) => (
              <option value={i} key={i}>
                {`第 ${i} 周`}
              </option>
            ))}
          </select>
          <button
            type="button"
            title="下一周"
            aria-label="下一周"
            disabled={weekIndex < 0 || weekIndex >= weeks.length - 1}
            onClick={() => setWeek(weeks[weekIndex + 1] ?? null)}
          >
            <ChevronRight size={17} />
          </button>
          <button
            type="button"
            className="tt-today"
            onClick={() => {
              setTerm("");
              setWeek(null);
              setDay(((new Date(`${shanghaiDate()}T00:00:00Z`).getUTCDay() + 6) % 7) + 1);
            }}
          >
            今天
          </button>
        </div>
        <div className="tt-actions">
          <button
            type="button"
            title="同步课表"
            aria-label="同步课表"
            disabled={syncing}
            onClick={() => void manualSync()}
          >
            <RefreshCw size={17} className={syncing ? "spin" : ""} />
          </button>
        </div>
      </div>
      <div className="tt-meta">
        <span>
          {dateFor(1) ? `${dateFor(1)} 至 ${dateFor(7)}` : "该学期暂无日期映射"}{" "}
          · {lessons.length} 条安排
        </span>
        <span>
          {syncing
            ? "检查更新中"
            : selected?.checkedAt
              ? `已检查 ${timestamp(selected.checkedAt)}`
              : "尚未同步"}
        </span>
      </div>
      {loading && !snapshot ? (
        <div className="loading">正在读取课表...</div>
      ) : !snapshot ? (
        <div className="tt-empty">
          {failed ? "课表读取失败" : "尚无本地课表"}
          <button
            type="button"
            className="secondary-button"
            disabled={syncing}
            onClick={() => void manualSync()}
          >
            重新同步
          </button>
        </div>
      ) : (
        <>
          <div className="tt-desktop">
            <div
              className="tt-board"
              style={{ "--periods": maxPeriod } as CSSProperties}
            >
              <div className="tt-axis">
                <div className="tt-day-heading">节次</div>
                {Array.from({ length: maxPeriod }, (_, i) => {
                  const p = snapshot.periods.find((p) => p.period === i + 1);
                  return (
                    <div className="tt-period" key={i}>
                      <b>{i + 1}</b>
                      {p ? (
                        <small>
                          {p.startTime}
                          <br />
                          {p.endTime}
                        </small>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              {weekdays.map((name, index) => {
                const dayLessons = lessons.filter((l) => l.day === index + 1);
                const layout = lessonLanes(dayLessons);
                const date = dateFor(index + 1);
                return (
                  <div
                    key={name}
                    className={`tt-day ${date === today ? "is-today" : ""}`}
                  >
                    <div className="tt-day-heading">
                      <strong>{name}</strong>
                      {date ? <small>{date.slice(5)}</small> : null}
                    </div>
                    <div
                      className="tt-day-slots"
                      style={{
                        gridTemplateColumns: `repeat(${layout.columns},minmax(0,1fr))`,
                      }}
                    >
                      {dayLessons.map((l) => (
                        <article
                          key={l.key}
                          className="tt-lesson"
                          style={{
                            background: `hsl(${tone(l.courseCode || l.name)} 24% 91%)`, borderColor: `hsl(${tone(l.courseCode || l.name)} 20% 70%)`,
                            gridRow: `${l.startPeriod} / ${l.endPeriod! + 1}`,
                            gridColumn: layout.lanes[l.key],
                          }}
                        >
                          <LessonContent
                            lesson={l}
                            periods={snapshot.periods}
                          />
                        </article>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="tt-mobile">
            <div className="tt-day-tabs" role="tablist" aria-label="星期">
              {weekdays.map((name, index) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={day === index + 1}
                  onClick={() => setDay(index + 1)}
                >
                  {name}
                  {dateFor(index + 1) ? (
                    <small>{dateFor(index + 1)!.slice(5)}</small>
                  ) : null}
                </button>
              ))}
            </div>
            <div className="tt-agenda">
              {lessons
                .filter((l) => l.day === day)
                .map((l) => (
                  <article
                    key={l.key}
                    className="tt-lesson"
                    style={{background: `hsl(${tone(l.courseCode || l.name)} 24% 91%)`, borderColor: `hsl(${tone(l.courseCode || l.name)} 20% 70%)`}}
                  >
                    <LessonContent lesson={l} periods={snapshot.periods} />
                  </article>
                ))}
              {!lessons.some((l) => l.day === day) ? (
                <p className="tt-empty">当天无排课</p>
              ) : null}
            </div>
          </div>
          {!lessons.length ? (
            <p className="tt-week-empty">
              本周无定时排课
            </p>
          ) : null}
          {unscheduled.length ? (
            <section className="tt-unscheduled">
              <h3>
                未排具体时间 <small>{unscheduled.length}</small>
              </h3>
              {unscheduled.map((l) => (
                <div key={l.key}>
                  <strong>{l.name}</strong>
                  <span>{l.teacher}</span>
                  <span>{l.weekText || "周次待定"}</span>
                  {l.note ? <small>{l.note}</small> : null}
                </div>
              ))}
            </section>
          ) : null}
        </>
      )}
    </section>
  );
}
