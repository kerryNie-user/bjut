import { dayNumbers, lessonRange, periodRange, weekdays } from "./agenda.js";
import { describeSemester } from "./semester.js";
import { timetableBands, type Lesson, type TimetableData } from "./timetable.js";

function weekLabel(weeks: number[]): string {
  const sorted = [...new Set(weeks)].sort((a, b) => a - b);
  const first = sorted[0];
  if (!first) return "";
  if (sorted.length === 1) return "第" + first + "周";
  if (sorted.length >= 3 && sorted.every((n, i) => n === first + i * 2))
    return first + "–" + sorted.at(-1) + (first % 2 ? "周（单）" : "周（双）");
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]!;
    while (sorted[i + 1] === sorted[i]! + 1) i++;
    ranges.push(sorted[i] === start ? String(start) : start + "–" + sorted[i]);
  }
  return ranges.join("、") + "周";
}

type Course = Pick<Lesson, "name" | "location" | "weeks"> & {
  startPeriod: number;
  endPeriod: number;
  time: string;
};

type Block = { startPeriod: number; endPeriod: number; courses: Course[] };

// Overlapping periods on different weeks share one cell. Preserve each exact
// period range inside that cell if their start or end times differ.
function blocks(courses: Course[]) {
  const groups: Block[] = [];
  for (const course of courses.sort(
    (a, b) => a.startPeriod - b.startPeriod || (a.weeks[0] ?? 0) - (b.weeks[0] ?? 0),
  )) {
    const prev = groups.at(-1);
    if (prev && prev.endPeriod >= course.startPeriod) {
      prev.endPeriod = Math.max(prev.endPeriod, course.endPeriod);
      prev.courses.push(course);
    } else {
      groups.push({ startPeriod: course.startPeriod, endPeriod: course.endPeriod, courses: [course] });
    }
  }
  return groups.map((group) => ({
    start: group.startPeriod,
    end: group.endPeriod,
    courses: group.courses.map((course) => ({
      name: course.name,
      location: course.location || "教室待定",
      when: [
        group.courses.some((c) => c.startPeriod !== group.startPeriod || c.endPeriod !== group.endPeriod)
          ? periodRange(course) + "节"
          : "",
        weekLabel(course.weeks) || "周次待定",
        course.time,
      ]
        .filter(Boolean)
        .join(" · "),
    })),
  }));
}

// Only the fields drawn on the shared image leave this function.
export function semesterTable({ term, lessons, periods }: TimetableData) {
  const year = describeSemester(term.code, term.code).academicYear;
  const days = dayNumbers.map(() => new Map<string, Course>());
  const pending: string[] = [];
  const campuses = new Set(lessons.filter((l) => l.day).map((l) => l.campusId));
  const relevant = periods.filter((p) => campuses.has(p.campusId));
  const times = new Map<number, string>();
  const mixed = relevant.some((p) => {
    const clock = p.startTime + "–" + p.endTime;
    if (times.has(p.period)) return times.get(p.period) !== clock;
    times.set(p.period, clock);
    return false;
  });
  for (const lesson of lessons) {
    const { day, startPeriod, endPeriod, name, location, weeks } = lesson;
    if (!day || !startPeriod || !endPeriod || endPeriod < startPeriod) {
      pending.push([name, location, weekLabel(weeks)].filter(Boolean).join(" · "));
      continue;
    }
    const hours = mixed ? lessonRange(lesson, periods) : null;
    const time = hours ? hours.start + "–" + hours.end : "";
    const column = days[day - 1]!;
    const key = JSON.stringify([name, location, startPeriod, endPeriod, time]);
    const entry = column.get(key);
    if (entry) entry.weeks.push(...weeks);
    else column.set(key, { name, location, startPeriod, endPeriod, time, weeks: [...weeks] });
  }
  const bands = days.some((day) => day.size)
    ? timetableBands({ term, lessons, periods: relevant.length ? relevant : periods }, true)
    : [];
  return {
    title: year + " 学年  ·  第 " + term.semester + " 学期",
    filename: term.code.slice(0, 9) + "学年-第" + term.semester + "学期-课表.png",
    rows: bands.map((band) => ({
      start: band.startPeriod,
      end: band.endPeriod,
      label: periodRange(band),
      time: !mixed && band.startTime && band.endTime ? band.startTime + "–" + band.endTime : "",
    })),
    columns: days.map((column, index) => ({ label: weekdays[index]!, cells: blocks([...column.values()]) })),
    pending: [...new Set(pending)],
  };
}
