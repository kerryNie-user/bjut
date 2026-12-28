import { z } from "zod";
import { sortTermCodesNewestFirst } from "./semester.js";

export const termCodeSchema = z.string().regex(/^\d{4}-\d{4}-[12]$/)
  .refine(code => Number(code.slice(5, 9)) === Number(code.slice(0, 4)) + 1);
export const lessonSchema = z.object({
  key: z.string(),
  name: z.string().min(1),
  courseCode: z.string(),
  teacher: z.string(),
  location: z.string(),
  campusId: z.string(),
  campus: z.string(),
  day: z.number().int().min(1).max(7).nullable(),
  startPeriod: z.number().int().min(1).max(30).nullable(),
  endPeriod: z.number().int().min(1).max(30).nullable(),
  weeks: z.array(z.number().int().min(1).max(60)),
  weekText: z.string(),
  note: z.string(),
});
export const periodSchema = z.object({
  campusId: z.string(),
  period: z.number().int().positive(),
  startTime: z.string(),
  endTime: z.string(),
});
export const timetableTermSchema = z.object({
  code: termCodeSchema,
  year: z.number().int(),
  semester: z.number().int().min(1).max(2),
  startDate: z.iso.date().nullable(),
  maxWeek: z.number().int().min(1).max(60),
});
export const revisionSchema = z.object({
  id: z.number().int(),
  termCode: termCodeSchema,
  observedAt: z.string(),
  lessonCount: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
});
export const snapshotSchema = z.object({
  term: timetableTermSchema,
  revision: revisionSchema,
  lessons: z.array(lessonSchema),
  periods: z.array(periodSchema),
});
export const timetableViewSchema = z.object({
  currentTerm: termCodeSchema.nullable(),
  terms: z.array(
    timetableTermSchema.extend({ checkedAt: z.string().nullable() }),
  ),
  snapshot: snapshotSchema.nullable(),
  revisions: z.array(revisionSchema),
});
export type Lesson = z.infer<typeof lessonSchema>;
export type Period = z.infer<typeof periodSchema>;
export type TimetableTerm = z.infer<typeof timetableTermSchema>;
export type TimetableData = {
  term: TimetableTerm;
  lessons: Lesson[];
  periods: Period[];
};
export type TimetableView = z.infer<typeof timetableViewSchema>;

export function shanghaiDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

// “今天”按开学日期定位。教务默认项可能已经切到下学期。
export function teachingTermOn(view: TimetableView | null, today: string) {
  return view?.terms.find(term => term.startDate && today >= term.startDate &&
    today <= weekDate(term.startDate, term.maxWeek, 7))?.code ?? view?.currentTerm;
}

// 学期菜单可以查询没有快照的学期。日期只补充选项，不改教务确认的当前学期。
export function timetableTermChoices(view: TimetableView | null, today: string): string[] {
  const codes = new Set(view?.terms.map(term => term.code));
  const year = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) < 8 ? 1 : 0);
  codes.add(`${year}-${year + 1}-1`);
  codes.add(`${year}-${year + 1}-2`);
  const current = teachingTermOn(view, today) ?? view?.terms[0]?.code;
  if (current) {
    const start = Number(current.slice(0, 4));
    codes.add(current);
    codes.add(current.endsWith("-1") ? `${start}-${start + 1}-2` : `${start + 1}-${start + 2}-1`);
  }
  return sortTermCodesNewestFirst([...codes]);
}

export function teachingWeek(startDate: string, now = new Date()): number {
  return (
    Math.floor(
      (Date.parse(shanghaiDate(now)) - Date.parse(startDate)) / 604800000,
    ) + 1
  );
}
export function weekDate(startDate: string, week: number, day: number): string {
  return new Date(Date.parse(startDate) + ((week - 1) * 7 + day - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
}
// The weekly view groups the time axis in pairs. A printed cell can span
// several rows, so only split a pair when a course actually uses half of it.
export function timetableBands(data: TimetableData, splitAtLessons = false) {
  const { lessons, periods } = data;
  const last = Math.max(1, ...periods.map(p=>p.period), ...lessons.map(l=>l.endPeriod ?? 0));
  const cuts = new Set<number>();
  if (splitAtLessons) {
    for (const {startPeriod, endPeriod} of lessons) {
      if (startPeriod && endPeriod) {
        cuts.add(startPeriod);
        cuts.add(endPeriod + 1);
      }
    }
  }
  const bands = [];
  for (let start = 1; start <= last;) {
    const end = start % 2 && start < last && !cuts.has(start + 1) ? start + 1 : start;
    const first = periods.find(p=>p.period === start);
    const final = periods.find(p=>p.period === end && p.campusId === first?.campusId);
    bands.push({ startPeriod:start, endPeriod:end, startTime:first?.startTime, endTime:final?.endTime });
    start = end + 1;
  }
  return bands;
}

export function lessonLanes(
  lessons: Pick<Lesson, "key" | "startPeriod" | "endPeriod">[],
) {
  const ends: number[] = [];
  const lanes: Record<string, number> = {};
  for (const l of [...lessons].sort(
    (a, b) => (a.startPeriod ?? 0) - (b.startPeriod ?? 0),
  )) {
    let lane = ends.findIndex((end) => end < (l.startPeriod ?? 0));
    if (lane < 0) lane = ends.length;
    ends[lane] = l.endPeriod ?? 0;
    lanes[l.key] = lane + 1;
  }
  return { columns: Math.max(1, ends.length), lanes };
}
