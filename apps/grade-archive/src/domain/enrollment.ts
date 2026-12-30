import { z } from "zod";

export const categories = {
  major: "专业选修课",
  campus: "校选专业课",
  general: "通识选修课",
} as const;
const category = z.enum(["major", "campus", "general"]);
const filter = z.object({
  category,
  keyword: z.string(),
  day: z.number().int().min(0).max(7),
});
const section = z.object({
  id: z.string().min(1),
  category,
  code: z.string(),
  name: z.string(),
  className: z.string(),
  credits: z.string(),
  teacher: z.string(),
  schedule: z.string(),
  room: z.string(),
  campus: z.string(),
  note: z.string(),
  count: z.number().int().nonnegative(),
  capacity: z.number().int().nonnegative(),
  capped: z.boolean(),
  chosen: z.boolean(),
  conflict: z.string().nullable(),
  restriction: z.string().nullable(),
});
const schedule = z.object({
  checkedAt: z.string(),
  weeks: z.number().int().min(1).max(60),
  periods: z.number().int().min(1).max(30),
  courses: z.array(z.object({
    name: z.string(),
    meetings: z.array(z.object({
      day: z.number().int().min(1).max(7),
      first: z.number().int().min(1).max(30),
      last: z.number().int().min(1).max(30),
      weeks: z.array(z.number().int().min(1).max(60)),
    })),
  })),
});
const loading = z.object({
  kind: z.literal("loading"),
  message: z.string(),
  completed: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});
export const enrollmentEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle") }),
  loading,
]);
export const enrollmentSchema = z.object({
  revision: z.string(),
  reading: z.boolean().optional(),
  loading: loading.optional(),
  term: z.string(),
  checkedAt: z.string().nullable(),
  notice: z.string(),
  timetable: schedule.nullable().default(null),
  search: z.object({
    filter,
    checkedAt: z.string(),
    rows: z.array(section),
    more: z.boolean(),
    unscheduled: z.number().int(),
  }).nullable(),
});

export type CourseFilter = z.infer<typeof filter>;
export type Section = z.infer<typeof section>;
export type EnrollmentSchedule = z.infer<typeof schedule>;
export type Enrollment = z.infer<typeof enrollmentSchema>;
export type EnrollmentEvent = z.infer<typeof enrollmentEvent>;
export type EnrollmentProgress = { message: string; completed: number; total: number };

export type EnrollmentAction =
  | { action: "search"; filter: CourseFilter }
  | { action: "more"; revision: string }
  | { action: "timetable" };

function weekRanges(weeks: Set<number>) {
  const ranges: string[] = [];
  const sorted = [...weeks].sort((a, b) => a - b);
  if (sorted.length >= 3 && sorted.slice(1).every((w, i) => w === sorted[i]! + 2)) {
    return sorted[0] + "–" + sorted.at(-1) + (sorted[0]! % 2 ? " 单" : " 双");
  }
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i];
    while (sorted[i + 1] === sorted[i]! + 1) i++;
    ranges.push(sorted[i] === first ? String(first) : first + "–" + sorted[i]);
  }
  return ranges.join("、");
}

// A week counts once even if two meetings overlap in this period.
export function courseAvailability({ courses, weeks, periods }: EnrollmentSchedule) {
  const table = Array.from({ length: periods }, () =>
    Array.from({ length: 7 }, () => new Map<string, Set<number>>()));
  for (const course of courses) {
    for (const slot of course.meetings) {
      for (let period = slot.first; period <= Math.min(periods, slot.last); period++) {
        const cell = table[period - 1]?.[slot.day - 1];
        if (!cell) continue;
        const occupied = cell.get(course.name) ?? new Set<number>();
        for (const w of slot.weeks) if (w <= weeks) occupied.add(w);
        if (occupied.size) cell.set(course.name, occupied);
      }
    }
  }
  return table.map(row => row.map(cell => {
    const occupied = new Set<number>();
    const lessons = Array.from(cell, ([name, slot]) => {
      slot.forEach(w => occupied.add(w));
      return { name, weeks: Array.from(slot).sort((a, b) => a - b), label: weekRanges(slot) + "周" };
    });
    return { free: weeks - occupied.size, lessons };
  }));
}

// Keep split periods if any day changes class, including alternating weeks.
export function classBands(timetable: EnrollmentSchedule) {
  const rows = courseAvailability(timetable);
  return rows.flatMap((cells, i) => {
    const pair = i - i % 2;
    const together = rows[pair + 1] && JSON.stringify(rows[pair]) === JSON.stringify(rows[pair + 1]);
    if (together && i % 2) return [];
    return [{ period: together ? (i + 1) + "–" + (i + 2) : String(i + 1), cells }];
  });
}
