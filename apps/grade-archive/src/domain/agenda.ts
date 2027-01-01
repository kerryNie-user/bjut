import {
  shanghaiDate,
  weekDate,
  type Lesson,
  type Period,
  type TimetableData,
  type TimetableTerm,
} from "./timetable.js";
import type { Exam } from "./exams.js";
import type { LearningTask } from "./learning-tasks.js";

export const weekdays = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export const dayNumbers = [1, 2, 3, 4, 5, 6, 7];
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

export function clockLabel(value: number | Date) {
  return new Date(value).toLocaleTimeString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}
export function dayLabel(date: string, now: Date) {
  if (date === shanghaiDate(now)) return "今天";
  if (date === shanghaiDate(new Date(now.valueOf() + 86400000))) return "明天";
  return date.slice(5).replace("-", "/");
}
function stamp(date: string, time: string) {
  const hhmm = /^(\d\d?):([0-5]\d)/.exec(time);
  if (!hhmm || Number(hhmm[1]) > 23) return null;
  const at = Date.parse(`${date}T${hhmm[1]!.padStart(2, "0")}:${hhmm[2]}:00+08:00`);
  return Number.isFinite(at) ? at : null;
}

export function lessonRange(lesson: Lesson, periods: Period[]) {
  const onCampus = (num: number | null) => periods.find((p) => p.campusId === lesson.campusId && p.period === num);
  const start = onCampus(lesson.startPeriod)?.startTime;
  const end = onCampus(lesson.endPeriod)?.endTime;
  return start && end ? { start, end } : null;
}
export function periodRange(lesson: Pick<Lesson, "startPeriod" | "endPeriod">) {
  return lesson.startPeriod === lesson.endPeriod
    ? String(lesson.startPeriod)
    : `${lesson.startPeriod}–${lesson.endPeriod}`;
}
export function copyLine(lesson: Lesson, periods: Period[], date: string | null, week: number) {
  const time = lessonRange(lesson, periods);
  const when = date ? date + " " + weekdays[lesson.day! - 1] : `第${week}周 ${weekdays[lesson.day! - 1]}`;
  return [
    lesson.name,
    when,
    time ? time.start + "–" + time.end : periodRange(lesson) + " 节",
    lesson.location || "教室待定",
  ]
    .map(clean)
    .join(" · ");
}

// 教务可能已经发布下学期的课表，总览只取今天实际所在的教学学期。
export function agendaTerm(terms: TimetableTerm[], today: string) {
  return terms
    .filter(term => term.startDate && term.startDate <= today && today <= weekDate(term.startDate, term.maxWeek, 7))
    .sort((a, b) => b.startDate!.localeCompare(a.startDate!))[0]?.code;
}

export type Appointment = {
  termCode: string;
  lesson: Lesson;
  date: string;
  week: number;
  start: number | null;
  end: number | null;
  ongoing: boolean;
};
export function upcomingLessons(data: TimetableData | null | undefined, now: Date, includePastToday = false) {
  const items: Appointment[] = [];
  const today = shanghaiDate(now);
  if (!data?.term.startDate) return items;
  for (const lesson of data.lessons) {
    if (!lesson.day || !lesson.startPeriod || !lesson.endPeriod) continue;
    const time = lessonRange(lesson, data.periods);
    for (const week of lesson.weeks) {
      const date = weekDate(data.term.startDate, week, lesson.day);
      if (date < today || (includePastToday && date !== today)) continue;
      const start = time && stamp(date, time.start);
      const end = time && stamp(date, time.end);
      if (!includePastToday && date === today && (end == null || end <= now.getTime())) continue;
      items.push({
        termCode: data.term.code,
        lesson,
        date,
        week,
        start,
        end,
        ongoing: start != null && end != null && start <= now.getTime() && end > now.getTime(),
      });
    }
  }
  return items.sort(byStart);
}
function byStart(a: Appointment, b: Appointment) {
  return (
    a.date.localeCompare(b.date) ||
    (a.start ?? Infinity) - (b.start ?? Infinity) ||
    a.lesson.startPeriod! - b.lesson.startPeriod!
  );
}
export function classAgenda(terms: TimetableData[], now: Date) {
  const today = terms.flatMap((term) => upcomingLessons(term, now, true)).sort(byStart);
  const next = terms
    .flatMap((term) => upcomingLessons(term, now))
    .filter((item) => !item.ongoing)
    .sort(byStart)[0];
  return { today, next };
}

export function examClock(text: string) {
  const match = /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(text);
  if (!match) return { date: null, start: null, end: null };
  const date = `${match[1]}-${match[2]!.padStart(2, "0")}-${match[3]!.padStart(2, "0")}`;
  const value = Date.parse(date);
  if (!Number.isFinite(value) || new Date(value).toISOString().slice(0, 10) !== date)
    return { date: null, start: null, end: null };
  const times = text.replaceAll("：", ":").match(/\d{1,2}:\d{2}(?::\d{2})?/g) ?? [];
  return { date, start: times[0] ? stamp(date, times[0]) : null, end: times[1] ? stamp(date, times[1]) : null };
}
export type ExamEvent = {
  key: string;
  title: string;
  date: string | null;
  start: number | null;
  end: number | null;
} & ({ source: "教务"; exam: Exam; termCode?: string | null } | { source: "学习通"; task: LearningTask });

export function examTimeline(exams: Exam[], tasks: LearningTask[], termCode?: string | null): ExamEvent[] {
  const events: ExamEvent[] = exams.map((exam, i) => ({
    ...examClock(exam.time),
    title: exam.name,
    key: "official-" + (termCode ?? "") + "-" + i,
    source: "教务",
    exam,
    termCode: termCode ?? null,
  }));
  for (const task of tasks) {
    const start = task.at ? Date.parse(task.at) : null;
    events.push({
      key: task.id,
      source: "学习通",
      title: task.title,
      task,
      start,
      end: null,
      date: start == null ? null : shanghaiDate(new Date(start)),
    });
  }
  return events.sort(byExamTime);
}
export function examMarkLabel(exam: Exam) {
  return [exam.name, exam.time].filter(Boolean).join(" ");
}

// Apply explicit matches before splitting today's cards or limiting the list.
// A stale mark must not hide a quiz if its official exam is no longer present.
export function homeExams(events: ExamEvent[], marks: Readonly<Record<string, string>>) {
  const official = new Set(events.flatMap(event => event.source === "教务" ? [examMarkLabel(event.exam)] : []));
  return events.filter(event => event.source === "教务" || !official.has(marks[event.key] ?? ""));
}

export function byExamTime(a: ExamEvent, b: ExamEvent) {
  return (
    (a.date ?? "9999-12-31").localeCompare(b.date ?? "9999-12-31") || (a.start ?? Infinity) - (b.start ?? Infinity)
  );
}
// Preserve unknown start times but hide an explicit completion even when the
// provider never supplied a date. The original snapshots remain untouched.
export function activeExams(events: ExamEvent[], now: Date) {
  const today = shanghaiDate(now);
  return events.filter((event) => {
    if (
      event.source === "学习通" &&
      (["closed", "submitted"].includes(event.task.state) ||
        /^(?:已完成|已提交|已交|已结束|已关闭|已截止|已过期|待批阅|待批改|已批阅|已批改|缺考|逾期未交)/.test(
          event.task.status.trim(),
        ))
    )
      return false;
    if (event.source === "教务" && /取消|已结束|已完成/.test(event.exam.time)) return false;
    if (event.end !== null) return event.end > now.valueOf();
    return !event.date || event.date >= today;
  });
}

// 部分期末考试在最后一个授课周之后。教务有明确学期，学习通只能按校历日期归属。
export function examsByWeek(events: ExamEvent[], term: TimetableTerm | undefined, terms: TimetableTerm[]) {
  const weeks = new Map<number, ExamEvent[]>();
  if (!term?.startDate) return weeks;
  const start = term.startDate;
  const next = terms.flatMap(t => t.startDate && t.startDate > start ? [t.startDate] : []).sort()[0];
  for (const event of events) {
    if (!event.date || event.date < start || (next && event.date >= next)) continue;
    const week = Math.floor((Date.parse(event.date) - Date.parse(start)) / 604800000) + 1;
    if (week > 60) continue;
    if (event.source === "教务" && event.termCode) {
      if (event.termCode !== term.code) continue;
    } else if (week > term.maxWeek) continue;
    const entries = weeks.get(week) ?? [];
    entries.push(event);
    weeks.set(week, entries);
  }
  return weeks;
}

// 仅当考试的起止时间都与同校区的节次吻合时才占用格子。
export function examPeriods(event: ExamEvent, periods: Period[]) {
  if (event.start == null || event.end == null || event.start >= event.end) return null;
  const start = clockLabel(event.start);
  const end = clockLabel(event.end);
  for (const first of periods) {
    if (first.startTime !== start) continue;
    const last = periods.find(p => p.campusId === first.campusId && p.endTime === end && p.period >= first.period);
    if (last) return { key: "exam:" + event.key, startPeriod: first.period, endPeriod: last.period };
  }
  return null;
}

export function visibleDays(collapse: boolean, lessons: Lesson[], events: ExamEvent[], monday: string | null) {
  if (!collapse) return dayNumbers;
  const occupied = new Set(events.map((e) => e.date));
  return dayNumbers.filter(
    (day) =>
      day <= 5 ||
      lessons.some((lesson) => lesson.day === day) ||
      (!!monday && occupied.has(weekDate(monday, 1, day))),
  );
}
