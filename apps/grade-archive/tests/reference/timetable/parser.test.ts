import { expect, it } from "vitest";
import { ParserChangedError, TimetableNotOpenError } from "../../../src/domain/errors.js";
import {
  calendarTerm,
  parseCalendar,
  parseLessons,
  parsePeriods,
  parseTimetablePage,
  parseWeeks,
} from "./parser.js";

it("expands odd/even and discrete teaching weeks without filling excluded weeks", () => {
  expect(parseWeeks("1-8周(单),10-14周(双),16周")).toEqual([
    1, 3, 5, 7, 10, 12, 14, 16,
  ]);
  expect(() => parseWeeks("待定")).toThrow();
  expect(() => parseWeeks("9-2周")).toThrow();
  expect(parseWeeks("第7周")).toEqual([7]);
  expect(parseWeeks("第1周,第7周")).toEqual([1, 7]);
  expect(() => parseWeeks("1第7周")).toThrow();
});
it("keeps scheduled and unscheduled lessons and rejects malformed or closed payloads", () => {
  const payload = {
    xkkg: true,
    jfckbkg: true,
    kbList: [
      {
        kcmc: "操作系统",
        jxb_id: "a",
        kch: "CS1",
        xm: "教师",
        cdmc: "1教",
        xqj: "2",
        jcs: "1-2",
        zcd: "1-3周",
        xqh_id: "1",
      },
    ],
    sjkList: [
      { kcmc: "课程设计", jsxm: "教师乙", qsjsz: "8-13周", qtkcgs: "未排时间" },
    ],
    jxhjkcList: [],
  };
  const lessons = parseLessons(payload);
  expect(lessons).toHaveLength(2);
  expect(lessons[0]).toMatchObject({
    day: 2,
    startPeriod: 1,
    endPeriod: 2,
    weeks: [1, 2, 3],
    location: "1教",
  });
  expect(lessons[1]).toMatchObject({
    day: null,
    teacher: "教师乙",
    weeks: [8, 9, 10, 11, 12, 13],
  });
  expect(() => parseLessons({})).toThrow();
  expect(() => parseLessons({ ...payload, xkkg: false })).toThrow(TimetableNotOpenError);
  expect(() => parseLessons({ ...payload, xkkg: false, jfckbkg: false })).toThrow(ParserChangedError);
  expect(() => parseLessons({ ...payload, xkkg: false, xnxqsfkz: "true" })).toThrow(ParserChangedError);
  expect(() =>
    parseLessons({ ...payload, kbList: [{ ...payload.kbList[0], xqj: "9" }] }),
  ).toThrow();
  expect(parseLessons({ ...payload, kbList: [], sjkList: [] })).toEqual([]);
});
it("reads selected semester rather than future options", () => {
  expect(
    parseTimetablePage(
      '<select id="xnm"><option value="2027">2027</option><option value="2026" selected>2026</option></select><select id="xqm"><option selected value="3">1</option></select>',
    ),
  ).toEqual({ year: 2026, semester: 1, code: "2026-2027-1" });
});
it("uses the calendar week-one column, not the semester range start", () => {
  const html =
    '<table><thead><tr><th>2026-2027学年1学期(2026-08-31至2027-02-14)</th></tr><tr><th>9月</th></tr><tr><th>0</th><th>0</th><th>1</th><th>2</th></tr></thead><tbody><tr><th>一</th><td id="2026-08-31"></td><td id=""></td><td id="2026-09-07"></td><td id="2026-09-14"></td></tr></tbody></table>';
  expect(calendarTerm(html, "2026-12-27")).toBe("2026-2027-1");
  expect(calendarTerm(html, "2026-07-01")).toBeUndefined();
  expect(parseCalendar(html, "2026-2027-1")).toEqual({
    startDate: "2026-09-07",
    maxWeek: 2,
  });
  expect(parseCalendar(html, "2025-2026-1")).toBeNull();
  expect(
    parsePeriods([{ jcmc: "1", qssj: "08:00", jssj: "08:45" }], "1"),
  ).toEqual([
    { campusId: "1", period: 1, startTime: "08:00", endTime: "08:45" },
  ]);
});
