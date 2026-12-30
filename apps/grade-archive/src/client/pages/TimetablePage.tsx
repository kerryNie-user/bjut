import { Action, Button, Panel, SegmentedControl, Select, copyText, useToast } from "../components/ui";
import { z } from "zod";
import { activeExams, copyLine, examPeriods, examsByWeek, lessonRange, periodRange, visibleDays, weekdays } from "../../domain/agenda";
import { ExamLink } from "../components/ExamLink";
import { useExamPreview } from "../hooks/useAgenda";
import { useClock } from "../hooks/useCachedResource";
import { useStoredValue } from "../hooks/useStoredValue";
import { usePageLoading, useSlowRead } from "../hooks/usePageLoading";
import { CalendarDays, ClipboardList, ImageDown, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import {
  lessonLanes,
  shanghaiDate,
  teachingTermOn,
  teachingWeek,
  timetableBands,
  timetableTermChoices,
  termCodeSchema,
  weekDate,
  type Lesson,
  type Period,
  type TimetableView,
} from "../../domain/timetable.js";
import { useTermData } from "../hooks/useTermData";
import { onRefresh } from "../startup";
import { ApiError, snapshots, getTimetable, syncTimetable } from "../api";
import "../timetable.css";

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
function lessonTime(lesson: Lesson, periods: Period[]) {
  const time = lessonRange(lesson, periods);
  const label = periodRange(lesson) + " 节";
  return time ? `${label} ${time.start}–${time.end}` : label;
}

function LessonContent({ lesson }: { lesson: Lesson }) {
  return (
    <>
      <strong>{lesson.name}</strong>
      <span>{lesson.location || "教室待定"}</span>
      <span>{lesson.teacher || "教师待定"}</span>
      <small>{lesson.weekText}</small>
      {lesson.note ? <small>{lesson.note}</small> : null}
    </>
  );
}
export type WeekSelection = { term: string; week: number | null; day: number | null };

function teachingTermOverride(view: TimetableView | null) {
  const current = teachingTermOn(view, shanghaiDate());
  return current && current !== view?.currentTerm ? current : "";
}

export function TimetablePage({ selection }: { selection?: RefObject<WeekSelection | null> } = {}) {
  const [term, setTerm] = useState(
    () => termCodeSchema.safeParse(new URLSearchParams(location.search).get("term")).data ??
      teachingTermOverride(snapshots.timetable.read()),
  );
  const { data, accept, select } = useTermData(snapshots.timetable, term);
  const { notify, begin, dismissOperation } = useToast();
  const selectedTerm = term || data?.snapshot?.term.code || "";
  const [weekOverride, setWeek] = useState<number | null>(() =>
    selection?.current?.term === selectedTerm ? selection.current.week : null,
  );
  const now = useClock();
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const slowRead = useSlowRead(loading || refreshing);
  usePageLoading(loading && !data);
  const [failure, setFailure] = useState("");
  const [day, setDay] = useState<number | null>(() =>
    selection?.current?.term === selectedTerm ? selection.current.day : null,
  );
  useLayoutEffect(() => {
    if (selection) selection.current = { term: selectedTerm, week: weekOverride, day };
  }, [selection, selectedTerm, weekOverride, day]);
  const requestNumber = useRef(0);
  const busy = useRef<number | null>(null);
  const report = useCallback((error: unknown) => {
    if (error instanceof ApiError && error.code === "TIMETABLE_NOT_OPEN") {
      setFailure("本次未获取到该学期课表");
      return;
    }
    setFailure("课表读取失败");
    window.dispatchEvent(new CustomEvent("bjut:academic-status", { detail: "failed" }));
  }, []);

  const read = useCallback(
    async (id: number) => {
      const result = await getTimetable(term || undefined);
      if (id !== requestNumber.current) return;
      accept(result, term);
      const teaching = !term && teachingTermOverride(result);
      if (teaching) {
        // 冷启动时先读到教务默认学期，随后只同步实际在读的学期。
        ++requestNumber.current;
        setTerm(teaching);
        select(teaching);
      }
      setFailure("");
    },
    [term, accept, select],
  );
  useEffect(() => {
    let active = true;
    const id = ++requestNumber.current;
    setLoading(true);
    setSyncing(false);
    setFailure("");
    setRefreshing(false);
    const refresh = async () => {
      if (!active || busy.current === id || document.visibilityState === "hidden") return;
      busy.current = id;
      setRefreshing(true);
      try {
        await syncTimetable(term || undefined, { automatic: true });
        if (active) await read(id);
      } catch (error) {
        if (active) {
          report(error);
          notify({ operation: "timetable", kind: "error", message: error instanceof Error ? error.message : "课表查询失败" });
        }
      } finally {
        if (busy.current === id) busy.current = null;
        if (active) setRefreshing(false);
      }
    };
    void read(id)
      .catch((error) => {
        if (active) report(error);
      })
      .finally(() => {
        if (active && id === requestNumber.current) {
          setLoading(false);
          void refresh();
        }
      });
    const unsubscribe = onRefresh("Timetable", refresh);
    const visible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      active = false;
      ++requestNumber.current;
      unsubscribe();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [term, report, read, notify]);

  const [collapse, setCollapse] = useStoredValue("bjut:timetable:hide-empty-weekend", z.boolean(), false);
  const [saving, setSaving] = useState(false);
  const snapshot = data?.snapshot;
  const events = activeExams(useExamPreview(!!snapshot, selectedTerm), now);
  const examWeeks = examsByWeek(events, snapshot?.term, data?.terms ?? []);
  const activeTerm = term || data?.currentTerm || data?.terms[0]?.code || "";
  const selected = data?.terms.find((t) => t.code === activeTerm);
  const today = shanghaiDate(now);
  const codes = timetableTermChoices(data ?? snapshots.timetable.read(), today);
  if (!codes.includes(activeTerm)) codes.unshift(activeTerm);
  const termOptions = codes.map((value) => ({
    value,
    label: value ? `${value.slice(0, 9)} · 第 ${value.at(-1)} 学期` : "当前学期",
  }));
  const checkedAt = selected?.checkedAt;
  const currentWeek = snapshot?.term.startDate ? teachingWeek(snapshot.term.startDate, now) : 1;
  const teachingWeeks = new Set(
    snapshot?.lessons
      .filter((l) => l.day !== null)
      .flatMap((l) => l.weeks)
      .filter((w) => Number.isInteger(w) && w > 0) ?? [],
  );
  for (const examWeek of examWeeks.keys()) teachingWeeks.add(examWeek);
  const weeks = [...teachingWeeks].sort((a, b) => a - b);
  const todayTerm = teachingTermOn(data, today);
  const desiredWeek = weekOverride ?? (activeTerm === todayTerm || examWeeks.has(currentWeek) ? currentWeek : 1);
  const week = weeks.find((w) => w >= desiredWeek) ?? weeks.at(-1) ?? 1;
  const weekIndex = weeks.indexOf(week);
  const lessons = snapshot?.lessons.filter((l) => l.day !== null && l.weeks.includes(week)) ?? [];
  const unscheduled = snapshot?.lessons.filter((l) => l.day === null) ?? [];
  const pairs = snapshot ? timetableBands(snapshot) : [];
  const maxPeriod = pairs.at(-1)?.endPeriod ?? 1;
  const canExport = snapshot?.term.code === activeTerm && snapshot.lessons.length > 0;
  const dateFor = (d: number) => (snapshot?.term.startDate ? weekDate(snapshot.term.startDate, week, d) : null);
  const weekExams = examWeeks.get(week) ?? [];
  const exams = weekExams.map(event => ({ event, range: examPeriods(event, snapshot?.periods ?? []) }));
  const extraRow = exams.some(({ range }) => !range);
  const examsFor = (day: number) => weekExams.filter(event => event.date === dateFor(day));
  const days = visibleDays(collapse, lessons, weekExams, dateFor(1));
  const todayDay = ((new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7) + 1;
  const firstExamDay = !lessons.length ? days.find(d => examsFor(d).length) : undefined;
  const preferredDay = day ?? firstExamDay ?? todayDay;
  const shownDay = days.includes(preferredDay) ? preferredDay : days[0]!;
  async function copyLesson(lesson: Lesson) {
    if (!snapshot || !lesson.day) return;
    try {
      await copyText(copyLine(lesson, snapshot.periods, dateFor(lesson.day), week));
      notify({ kind: "success", message: "已复制" + lesson.name + "的上课信息" });
    } catch {
      notify({ kind: "error", message: "无法复制，请检查浏览器的剪贴板权限" });
    }
  }
  async function exportSemester() {
    if (!snapshot || !canExport || saving) return;
    setSaving(true);
    const finish = begin("timetable-export", "正在导出课表");
    try {
      const { saveSemester } = await import("../semester-image");
      await saveSemester(snapshot);
      finish("已导出学期课表");
    } catch (error) {
      finish({ kind: "error", message: error instanceof Error ? error.message : "图片生成失败" });
    } finally {
      setSaving(false);
    }
  }
  async function manualSync() {
    const id = requestNumber.current;
    if (busy.current === id) return;
    busy.current = id;
    setSyncing(true);
    const finish = begin("timetable", "正在同步课表");
    try {
      await syncTimetable(activeTerm || undefined);
      if (id !== requestNumber.current) return;
      await read(id);
      if (id !== requestNumber.current) return;
      finish("课表已更新");
      window.dispatchEvent(new CustomEvent("bjut:academic-status", { detail: "succeeded" }));
    } catch (error) {
      if (id !== requestNumber.current) return;
      report(error);
      finish({ kind: "error", message: error instanceof Error ? error.message : "课表更新失败" });
    } finally {
      if (busy.current === id) busy.current = null;
      if (id === requestNumber.current) setSyncing(false);
      else finish();
    }
  }
  function selectTerm(next: string) {
    if (term === next) return;
    dismissOperation("timetable");
    setTerm(next);
    const url = new URL(location.href);
    if (next) url.searchParams.set("term", next);
    else url.searchParams.delete("term");
    history.replaceState(history.state, "", url);
    setLoading(true);
    setFailure("");
    setWeek(null);
    select(next);
  }
  return (
    <section className="timetable-page" aria-label="课表">
      <div className="tt-toolbar">
        <div className="tt-term">
          <CalendarDays size={17} aria-hidden="true" />
          <Select aria-label="学期" value={activeTerm} onChange={selectTerm} options={termOptions} />
        </div>
        <div className="tt-week-controls">
          <Action
            data-tip="上一周"
            aria-label="上一周"
            disabled={weekIndex <= 0}
            onClick={() => setWeek(weeks[weekIndex - 1] ?? null)}
          >
            <ChevronLeft size={17} />
          </Action>
          <Select
            aria-label="教学周"
            value={weeks.length ? String(week) : ""}
            disabled={!weeks.length}
            onChange={(value) => setWeek(Number(value))}
            options={
              weeks.length
                ? weeks.map((i) => ({ value: String(i), label: `第 ${i} 周` }))
                : [{ value: "", label: snapshot ? "暂无排课周" : "教学周" }]
            }
          />
          <Action
            data-tip="下一周"
            aria-label="下一周"
            disabled={weekIndex < 0 || weekIndex >= weeks.length - 1}
            onClick={() => setWeek(weeks[weekIndex + 1] ?? null)}
          >
            <ChevronRight size={17} />
          </Action>
          <Action
            className="tt-today"
            onClick={() => {
              selectTerm(todayTerm === data?.currentTerm ? "" : (todayTerm ?? ""));
              setWeek(null);
              setDay(todayDay);
            }}
          >
            今天
          </Action>
        </div>
        <div className="tt-actions">
          <Action
            className="tt-collapse"
            aria-label="自动收起空周末"
            aria-pressed={collapse}
            onClick={() => setCollapse(!collapse)}
          >
            <span aria-hidden="true" className="tt-switch" />
            收起空周末
          </Action>
          <Action
            data-tip="导出学期课表图片"
            aria-label="导出学期课表图片"
            onClick={() => void exportSemester()}
            aria-busy={saving}
            disabled={!canExport || saving}
          >
            <ImageDown size={17} />
          </Action>
          <Action
            data-tip="同步课表"
            aria-label="同步课表"
            disabled={syncing || refreshing || (loading && !snapshot)}
            onClick={() => void manualSync()}
          >
            <RefreshCw size={17} className={syncing || slowRead ? "spin" : ""} />
          </Action>
        </div>
      </div>
      <div className="tt-meta">
        <span>{dateFor(1) ? `${dateFor(1)} 至 ${dateFor(7)}` : ""}</span>
        <span className="tt-updated">
          {checkedAt && timestamp(checkedAt)}
        </span>
      </div>
      {!snapshot ? (
        <Panel as="div" className="tt-empty" role="status">
          {loading || syncing || refreshing ? "正在查询课表…" : failure || "尚未获取该学期课表"}
          <Button disabled={syncing || loading || refreshing} onClick={() => void manualSync()}>
            重新查询
          </Button>
        </Panel>
      ) : (
        <>
          <div className="tt-desktop">
            <div
              className="tt-board"
              data-exams={extraRow || undefined}
              style={{ "--periods": maxPeriod, "--day-count": days.length } as CSSProperties}
            >
              <div className="tt-axis">
                <div className="tt-day-heading">节次</div>
                {extraRow && <div className="tt-exam-axis"><ClipboardList size={16} />考试</div>}
                {pairs.map((pair) => (
                  <div className="tt-period" key={pair.startPeriod} style={{ gridRow: `span ${pair.endPeriod - pair.startPeriod + 1}` }}>
                    <b>{periodRange(pair)}</b>
                    {pair.startTime && pair.endTime && (
                      <small>
                        {pair.startTime}
                        <br />
                        {pair.endTime}
                      </small>
                    )}
                  </div>
                ))}
              </div>
              {pairs.map(({ startPeriod }) => (
                <div key={startPeriod} className="tt-divider" aria-hidden="true" style={{ gridRow: startPeriod + (extraRow ? 2 : 1) }} />
              ))}
              {days.map((number, column) => {
                const index = number - 1;
                const name = weekdays[index]!;
                const dayLessons = lessons.filter((l) => l.day === index + 1);
                const date = dateFor(index + 1);
                const dayExams = exams.filter(({ event }) => event.date === date);
                const layout = lessonLanes([...dayLessons, ...dayExams.flatMap(({ range }) => range ?? [])]);
                return (
                  <div
                    key={name}
                    style={{ gridColumn: column + 2 }}
                    className={`tt-day ${date === today ? "is-today" : ""}`}
                  >
                    <div className="tt-day-heading">
                      <strong>{name}</strong>
                      {date ? <small>{date.slice(5)}</small> : null}
                    </div>
                    {extraRow && <div className="tt-day-exams">
                      {dayExams.map(({ event, range }) => !range &&
                        <ExamLink key={event.key} event={event} className="tt-day-exam" />)}
                    </div>}
                    <div
                      className="tt-day-slots"
                      style={{
                        gridTemplateColumns: `repeat(${layout.columns},minmax(98px,1fr))`,
                      }}
                    >
                      {dayExams.map(({ event, range }) => range && (
                        <div className="tt-timed-exam" key={event.key} style={{
                          gridRow: range.startPeriod + " / " + (range.endPeriod + 1),
                          gridColumn: layout.lanes[range.key],
                        }}>
                          <ExamLink event={event} day="考试" className="tt-day-exam" />
                        </div>
                      ))}
                      {dayLessons.map((l) => (
                        <Action
                          title="点击复制上课信息"
                          onClick={() => void copyLesson(l)}
                          key={l.key}
                          aria-label={`${l.name}，${lessonTime(l, snapshot.periods)}`}
                          className="tt-lesson"
                          style={{
                            background: `hsl(${tone(l.courseCode || l.name)} 24% 91%)`,
                            borderColor: `hsl(${tone(l.courseCode || l.name)} 20% 70%)`,
                            gridRow: `${l.startPeriod} / ${l.endPeriod! + 1}`,
                            gridColumn: layout.lanes[l.key],
                          }}
                        >
                          <LessonContent lesson={l} />
                        </Action>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="tt-mobile">
            <SegmentedControl
              className="tt-day-tabs"
              style={{ "--day-count": days.length } as CSSProperties}
              role="tablist"
              aria-label="星期"
            >
              {days.map((number) => (
                <Action key={number} role="tab" aria-selected={shownDay === number} onClick={() => setDay(number)}>
                  {weekdays[number - 1]}
                  {examsFor(number).length > 0 && <span className="tt-exam-mark" role="img" aria-label="有考试" />}
                  {dateFor(number) ? <small>{dateFor(number)!.slice(5)}</small> : null}
                </Action>
              ))}
            </SegmentedControl>
            <div className="tt-agenda">
              {examsFor(shownDay).map(event =>
                <ExamLink key={event.key} event={event} day="考试" className="tt-day-exam" />)}
              {lessons
                .filter((l) => l.day === shownDay)
                .map((l) => (
                  <div key={l.key} className="tt-agenda-row">
                    <small className="tt-lesson-period">{lessonTime(l, snapshot.periods)}</small>
                    <Action
                      aria-label={"复制" + l.name + "上课信息"}
                      onClick={() => void copyLesson(l)}
                      className="tt-lesson"
                      style={{
                        background: `hsl(${tone(l.courseCode || l.name)} 24% 91%)`,
                        borderColor: `hsl(${tone(l.courseCode || l.name)} 20% 70%)`,
                      }}
                    >
                      <LessonContent lesson={l} />
                    </Action>
                  </div>
                ))}
              {!examsFor(shownDay).length && !lessons.some((l) => l.day === shownDay) ? <p className="tt-empty">当天无排课</p> : null}
            </div>
          </div>
          {!weekExams.length && !lessons.length ? <p className="tt-week-empty">本周无定时排课</p> : null}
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
