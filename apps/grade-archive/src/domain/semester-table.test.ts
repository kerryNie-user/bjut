import { describe, expect, it } from "vitest";
import { semesterTable } from "./semester-table.js";
import { timetableBands, type Lesson, type TimetableData } from "./timetable.js";

const term = { code: "2026-2027-2", year: 2026, semester: 2, maxWeek: 18, startDate: null };
const periods = [
  ["08:00", "08:45"],
  ["08:50", "09:35"],
  ["09:55", "10:40"],
  ["10:45", "11:30"],
].map(([startTime, endTime], i) => ({
  campusId: "a",
  period: i + 1,
  startTime: startTime!,
  endTime: endTime!,
}));
function lesson(changes: Partial<Lesson> = {}): Lesson {
  return {
    key: "internal",
    name: "课程一",
    courseCode: "hidden",
    teacher: "教师甲",
    location: "教室一",
    campusId: "a",
    campus: "校区",
    day: 1,
    startPeriod: 1,
    endPeriod: 2,
    weeks: [1, 2, 3],
    weekText: "raw",
    note: "私有备注",
    ...changes,
  };
}
const data = (lessons: Lesson[]): TimetableData => ({ term, periods, lessons });

describe("学期课表图片", () => {
  it("合并同地点排课的零散周次，保留非当前周、周末和未排时间的课程", () => {
    const source = data([
      lesson(),
      lesson({ weeks: [2, 5, 7, 8] }),
      lesson({ day: 7, name: "补课", weeks: [16], location: "" }),
      lesson({ day: null, startPeriod: null, endPeriod: null, name: "实践", weeks: [] }),
    ]);
    const table = semesterTable(source);
    expect(table.filename).toBe("2026-2027学年-第2学期-课表.png");
    expect(table.title).toMatch(/2026–2027.*第 2 学期/);
    expect(table.columns.map((day) => day.label)).toEqual([
      "周一",
      "周二",
      "周三",
      "周四",
      "周五",
      "周六",
      "周日",
    ]);
    expect(table.columns[0]?.cells[0]?.courses).toEqual([
      { name: "课程一", location: "教室一", when: "1–3、5、7–8周" },
    ]);
    expect(table.columns[6]?.cells[0]?.courses).toEqual([
      { name: "补课", location: "教室待定", when: "第16周" },
    ]);
    expect(table.pending).toEqual(["实践 · 教室一"]);
    expect(JSON.stringify(table)).not.toMatch(/教师|备注|internal|hidden|raw|校区/);
    expect(source.lessons[0]?.weeks).toEqual([1, 2, 3]);
  });

  it("连堂跨行，同一时段按单双周和教室分别列出，局部重叠附准确节次", () => {
    const table = semesterTable(
      data([
        lesson({ endPeriod: 4, weeks: [1, 3, 5, 7] }),
        lesson({ name: "课程二", location: "教室二", weeks: [2, 4, 6, 8] }),
        lesson({ startPeriod: 3, endPeriod: 4, location: "教室三", weeks: [2, 4, 6] }),
      ]),
    );
    expect(table.rows).toEqual([
      { start: 1, end: 2, label: "1–2", time: "08:00–09:35" },
      { start: 3, end: 4, label: "3–4", time: "09:55–11:30" },
    ]);
    expect(table.columns[0]?.cells).toEqual([
      {
        start: 1,
        end: 4,
        courses: [
          { name: "课程一", location: "教室一", when: "1–4节 · 1–7周（单）" },
          { name: "课程二", location: "教室二", when: "1–2节 · 2–8周（双）" },
          { name: "课程一", location: "教室三", when: "3–4节 · 2–6周（双）" },
        ],
      },
    ]);
  });

  it("跨组或单节课按真实起止拆格，不影响周视图的两节一组", () => {
    const source = data([
      lesson({ startPeriod: 2, endPeriod: 3 }),
      lesson({ day: 2, startPeriod: 4, endPeriod: 4 }),
    ]);
    const table = semesterTable(source);
    expect(table.rows.map((row) => row.label)).toEqual(["1", "2", "3", "4"]);
    expect(table.columns[0]?.cells[0]).toMatchObject({ start: 2, end: 3 });
    expect(table.rows[3]?.time).toBe("10:45–11:30");
    expect(timetableBands(source).map((b) => [b.startPeriod, b.endPeriod])).toEqual([
      [1, 2],
      [3, 4],
    ]);
  });

  it("校区作息不一致时，分别标在各自课程内", () => {
    const source = data([lesson(), lesson({ day: 2, campusId: "b" })]);
    source.periods = [
      ...periods,
      ...periods.map((p) => ({ ...p, campusId: "b", startTime: "08:30", endTime: "10:05" })),
    ];
    const table = semesterTable(source);
    expect(table.rows[0]?.time).toBe("");
    expect(table.columns[0]?.cells[0]?.courses[0]?.when).toContain("08:00–09:35");
    expect(table.columns[1]?.cells[0]?.courses[0]?.when).toContain("08:30–10:05");
  });

  it("只有未定时间的安排时不虚构上课时间或空白周表", () => {
    const table = semesterTable(
      data([lesson({ name: "课程三", day: null, startPeriod: null, endPeriod: null })]),
    );
    expect(table.rows).toHaveLength(0);
    expect(table.pending).toEqual(["课程三 · 教室一 · 1–3周"]);
  });
});
