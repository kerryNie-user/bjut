import { expect, it } from "vitest";
import { teachingWeek, weekDate, lessonLanes } from "./timetable.js";
it("computes Shanghai teaching weeks across day and semester boundaries", () => {
  expect(teachingWeek("2026-09-07", new Date("2026-09-06T15:59:00Z"))).toBe(0);
  expect(teachingWeek("2026-09-07", new Date("2026-09-06T16:00:00Z"))).toBe(1);
  expect(weekDate("2026-09-07", 2, 7)).toBe("2026-09-20");
});
it("puts overlapping lessons in separate columns, reusing columns for disjoint lessons", () => {
  expect(
    lessonLanes([
      { key: "a", startPeriod: 1, endPeriod: 2 },
      { key: "b", startPeriod: 2, endPeriod: 3 },
      { key: "c", startPeriod: 4, endPeriod: 5 },
    ]),
  ).toEqual({ columns: 2, lanes: { a: 1, b: 2, c: 1 } });
});
