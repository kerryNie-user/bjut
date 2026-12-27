import { expect, it } from "vitest";
import { teachingWeek, weekDate, lessonLanes, teachingTermOn, timetableTermChoices } from "./timetable.js";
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

it("offers the next semester even before its first snapshot without changing the active semester", () => {
  const view = { currentTerm: "2026-2027-1", snapshot: null, revisions: [], terms: [] };
  expect(timetableTermChoices(view, "2026-12-27")).toEqual(["2026-2027-2", "2026-2027-1"]);
  expect(view.currentTerm).toBe("2026-2027-1");
  expect(timetableTermChoices({ ...view, currentTerm: "2026-2027-2" }, "2027-04-27"))
    .toEqual(["2027-2028-1", "2026-2027-2", "2026-2027-1"]);
  expect(timetableTermChoices(null, "2026-12-27")).toEqual(["2026-2027-2", "2026-2027-1"]);
});

it("keeps the current teaching week separate from an early spring schedule", () => {
  const autumn = { code: "2026-2027-1", year: 2026, semester: 1, startDate: "2026-09-07", maxWeek: 23, checkedAt: null };
  const spring = { ...autumn, code: "2026-2027-2", semester: 2, startDate: null };
  const view = { currentTerm: spring.code, terms: [spring, autumn], snapshot: null, revisions: [] };
  expect(teachingTermOn(view, "2026-12-27")).toBe(autumn.code);
  expect(timetableTermChoices(view, "2026-12-27")).toEqual([spring.code, autumn.code]);
  expect(teachingTermOn(view, "2027-03-11")).toBe(spring.code);
});
