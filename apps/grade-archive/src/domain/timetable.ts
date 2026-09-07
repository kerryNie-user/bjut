import { z } from "zod";

export const termCodeSchema = z.string().regex(/^\d{4}-\d{4}-[12]$/);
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
