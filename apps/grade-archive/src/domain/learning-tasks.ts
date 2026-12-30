import { z } from "zod";
import { shanghaiDate, weekDate } from "./timetable.js";

export const taskListSchema = z.object({
  currentCourseIds: z.array(z.string()).optional(),
  checkedAt: z.iso.datetime({ offset: true }),
  items: z.array(
    z.object({
      id: z.string().regex(/^[0-9a-f]{64}$/),
      title: z.string(),
      course: z.string(),
      courseId: z.string().nullable(),
      state: z.enum(["pending", "submitted", "closed", "unknown"]),
      status: z.string(),
      at: z.iso.datetime({ offset: true }).nullable(),
      estimated: z.boolean(),
      direct: z.boolean(),
    }),
  ),
});
export type LearningTask = z.infer<typeof taskListSchema>["items"][number];
export type TaskKind = "work" | "exam";
export const taskFilters = {
  pending: "待交",
  today: "今天",
  week: "一周内",
  unknown: "时间未知",
  closed: "已截止",
  submitted: "已交",
  all: "全部",
} as const;
export type TaskFilter = keyof typeof taskFilters;

export function overdue(task: LearningTask, now: Date) {
  return (
    task.state === "closed" ||
    (task.state !== "submitted" && task.at !== null && Date.parse(task.at) < now.getTime())
  );
}

export function matchingTasks(items: LearningTask[], filter: TaskFilter, now: Date) {
  const today = shanghaiDate(now);
  const last = weekDate(today, 1, 7);
  return items
    .filter((item) => {
      if (filter === "all") return true;
      if (filter === "submitted") return item.state === "submitted";
      if (item.state === "submitted") return false;
      if (filter === "closed") return overdue(item, now);
      if (filter === "unknown") return item.at === null;
      if (overdue(item, now)) return false;
      if (filter === "pending") return true;
      if (!item.at) return false;
      const date = shanghaiDate(new Date(item.at));
      return filter === "today" ? date === today : date >= today && date <= last;
    })
    .sort((a, b) => (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
}
