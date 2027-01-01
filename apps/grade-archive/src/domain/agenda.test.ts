import { describe, it, expect } from "vitest";
import {
  activeExams,
  examMarkLabel,
  homeExams,
  agendaTerm,
  examsByWeek,
  examPeriods,
  classAgenda,
  copyLine,
  examTimeline,
  upcomingLessons,
  visibleDays,
} from "./agenda.js";
import { matchingTasks, type LearningTask } from "./learning-tasks.js";
import { lessonLanes, type TimetableData } from "./timetable.js";

const course = {
  name: "课程1",
  key: "lesson",
  day: 1,
  teacher: "教师",
  campus: "校园",
  location: "教室1",
  courseCode: "001",
  campusId: "1",
  startPeriod: 1,
  endPeriod: 2,
  weeks: [1, 2],
  note: "不可分享",
  weekText: "1-2周",
};
const data: TimetableData = {
  term: { startDate: "2026-12-21", code: "2026-2027-1", year: 2026, semester: 1, maxWeek: 2 },
  lessons: [course],
  periods: [
    { campusId: "1", period: 1, startTime: "08:00", endTime: "08:45" },
    { campusId: "1", period: 2, startTime: "08:50", endTime: "09:35" },
  ],
};
const exam = {
  time: "2026-12-27(09:00-11:00)",
  name: "课程1",
  location: "101",
  courseCode: "",
  seat: "",
  campus: "",
};
const task: LearningTask = {
  title: "课程1",
  course: "课程1",
  id: "t",
  courseId: null,
  at: null,
  state: "unknown",
  estimated: false,
  status: "",
  direct: false,
};
describe("学期日程", () => {
  it("首页只隐藏已明确标记且仍有对应教务考试的测验，保留同名场次和原始记录", () => {
    const later = { ...exam, time: "2026-12-28(09:00-11:00)" };
    const events = examTimeline([exam, later], [task, { ...task, id: "other" }], data.term.code);
    const marked = { [task.id]: "课程1 2026-12-27(09:00-11:00)" };
    expect(examMarkLabel(exam)).toBe(marked[task.id]);
    const shown = homeExams(events, marked);
    expect(shown.map(e => e.key)).toEqual(["official-" + data.term.code + "-0", "official-" + data.term.code + "-1", "other"]);
    expect(homeExams(events, {})).toHaveLength(4);
    expect(homeExams(examTimeline([later], [task]), marked)).toHaveLength(2);
    expect(homeExams(examTimeline([], [task]), marked)).toHaveLength(1);
  });
  it("skips holiday gaps at the end of a class, using Shanghai time", () => {
    expect(upcomingLessons(data, new Date("2026-12-21T01:34:00Z"))[0]?.ongoing).toBe(true);
    expect(upcomingLessons(data, new Date("2026-12-21T01:35:00Z"))[0]?.date).toBe("2026-12-28");
    expect(upcomingLessons(data, new Date("2026-12-28T01:35:00Z"))).toEqual([]);
  });
  it("keeps today's lesson when a later semester has already been published", () => {
    const next: TimetableData = {
      ...data,
      term: { ...data.term, code: "2026-2027-2", semester: 2, startDate: "2027-02-22" },
    };
    const calendars = [next.term, { ...next.term, startDate: null }, data.term];
    expect(agendaTerm(calendars, "2026-12-28")).toBe("2026-2027-1");
    expect(agendaTerm(calendars, "2027-01-12")).toBeUndefined();
    expect(agendaTerm(calendars, "2027-02-22")).toBe("2026-2027-2");
    const during = classAgenda([next, data], new Date("2026-12-28T00:42:00Z"));
    expect(during.today[0]).toMatchObject({ termCode: "2026-2027-1", ongoing: true });
    expect(during.next).toMatchObject({ termCode: "2026-2027-2", date: "2027-02-22" });
    expect(classAgenda([next, data], new Date("2026-12-20T16:07:00Z")).next?.date).toBe("2026-12-21");
    expect(classAgenda([next, data], new Date("2027-01-11T16:00:00Z")).today).toEqual([]);
  });
  it("期末可单独成周，同日多场按时间排列，待定和跨学期考试不占格", () => {
    const following = { ...data.term, startDate: "2027-02-22", code: "2026-2027-2" };
    const events = [
      ...examTimeline([
        { ...exam, name: "期末", time: "2027-01-04 09:00-11:00" },
        { ...exam, name: "开学前", time: "2026-12-20" },
        { ...exam, name: "时间待定", time: "待定" },
        { ...exam, name: "下个学期", time: "2027-02-22" },
        exam,
      ], [
        { ...task, title: "线上", at: "2026-12-27T00:15:00Z" },
        { ...task, title: "假期", at: "2027-01-04T00:15:00Z" },
      ], data.term.code),
      ...examTimeline([exam], [], following.code),
    ];
    const weeks = examsByWeek(events, data.term, [data.term, following]);
    expect([...weeks.keys()]).toEqual([1, 3]);
    expect(weeks.get(1)?.map(e => e.title)).toEqual(["线上", "课程1"]);
    expect(weeks.get(3)?.map(e => e.title)).toEqual(["期末"]);
    expect(examsByWeek(events, { ...data.term, startDate: null }, []).size).toBe(0);
  });
  it("两端时间与同一校区的节次匹配才放入对应课表格，重叠课程各占一列", () => {
    const [exact, offGrid, noEnd] = examTimeline([
      { ...exam, time: "2026-12-27 08:00–09:35" },
      { ...exam, time: "2026-12-27 08:10–09:35" },
      { ...exam, time: "2026-12-27 08:50" },
    ], []);
    const range = examPeriods(exact!, data.periods)!;
    expect(range).toMatchObject({ startPeriod: 1, endPeriod: 2 });
    expect(lessonLanes([course, range]).columns).toBe(2);
    expect(examPeriods(offGrid!, data.periods)).toBeNull();
    expect(examPeriods(noEnd!, data.periods)).toBeNull();
    expect(examPeriods(exact!, [data.periods[0]!, { ...data.periods[1]!, campusId: "2" }])).toBeNull();
  });
  it("copies only the public class facts", () => {
    expect(copyLine(course, data.periods, "2026-12-21", 1)).toEqual(
      "课程1 · 2026-12-21 周一 · 08:00–09:35 · 教室1",
    );
  });
  it("never merges equal titles and keeps occupied weekend columns independently", () => {
    const events = examTimeline([exam], [task]);
    expect(events.map((e) => e.source)).toEqual(["教务", "学习通"]);
    expect(visibleDays(true, [], events, "2026-12-21")).toEqual([1, 2, 3, 4, 5, 7]);
    expect(visibleDays(true, [{ ...course, day: 6 }], events, "2026-12-28")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(visibleDays(false, [], [], "2026-12-21")).toHaveLength(7);
  });
  it("没有开学日期时仍按本周真实课程收起空周末", () => {
    expect(visibleDays(true, [course], [], null)).toEqual([1, 2, 3, 4, 5]);
    expect(visibleDays(true, [{ ...course, day: 7 }], [], null)).toEqual([1, 2, 3, 4, 5, 7]);
    expect(visibleDays(false, [], [], null)).toHaveLength(7);
  });
  it("考试结束即隐藏，未给时间的待考保留，已完成的无日期测验也隐藏", () => {
    const start = new Date("2026-12-27T09:00:00+08:00");
    const end = new Date("2026-12-27T11:00:00+08:00");
    const events = examTimeline(
      [exam, { ...exam, time: "考试取消" }, { ...exam, name: "待定课程", time: "时间待定" }],
      [
        { ...task, status: "已截止" },
        { ...task, status: "待批改 " },
        { ...task, state: "closed" },
        { ...task, state: "submitted" },
        { ...task, status: "已完成 80 分" },
        { ...task, title: "待考测验", state: "pending" },
      ],
    );
    expect(activeExams(events, start).map((e) => e.title)).toEqual(["课程1", "待定课程", "待考测验"]);
    expect(activeExams(events, end).map((e) => e.title)).toEqual(["待定课程", "待考测验"]);
    expect(visibleDays(true, [], activeExams(events, end), "2026-12-21")).toHaveLength(5);
    expect(events).toHaveLength(9);
  });
  it("does not count unknown submission states as completed", () => {
    const now = new Date("2026-12-20T16:05:00Z");
    const rows: LearningTask[] = [
      task,
      { ...task, state: "submitted" },
      { ...task, at: "2026-12-20T17:00:00Z" },
      { ...task, at: "2026-12-27T06:00:00Z" },
      { ...task, at: "2026-12-28T00:00:00Z" },
    ];
    expect(matchingTasks(rows, "today", now)).toHaveLength(1);
    expect(matchingTasks(rows, "week", now)).toHaveLength(2);
    expect(matchingTasks(rows, "unknown", now)).toEqual([task]);
    expect(matchingTasks(rows, "submitted", now)).toHaveLength(1);
  });
});
