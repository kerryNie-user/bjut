import { describe, expect, it } from "vitest";
import { classBands, courseAvailability, type EnrollmentSchedule } from "./enrollment.js";

describe("选课时段", () => {
  const calendar: EnrollmentSchedule = {
    checkedAt: "2026-12-29T06:00:00Z", weeks: 16, periods: 12,
    courses: [
      { name: "甲", meetings: [
        { day: 5, first: 1, last: 2, weeks: [1,2,3,4,5,6,7,8] },
        { day: 2, first: 9, last: 10, weeks: [1,3,5,7,9,11,13,15] },
      ] },
      { name: "乙", meetings: [
        { day: 5, first: 2, last: 3, weeks: [6,7,8,9] },
        { day: 2, first: 9, last: 10, weeks: [2,4,6,8,10,12,14,16] },
      ] },
      { name: "待排", meetings: [] },
    ],
  };
  it("重叠时段的同一周只计一次，保留每门课的周次", () => {
    const grid = courseAvailability(calendar);
    expect(grid[0]?.[4]?.free).toBe(8);
    expect(grid[1]?.[4]?.free).toBe(7);
    expect(grid[1]?.[4]?.lessons.map(c => c.label)).toEqual(["1–8周", "6–9周"]);
    expect(grid[2]?.[4]?.free).toBe(12);
    expect(grid[8]?.[1]?.free).toBe(0);
    expect(grid[9]?.[1]?.lessons.map(c => c.label)).toEqual(["1–15 单周", "2–16 双周"]);
    expect(grid[11]?.[6]).toEqual({ free: 16, lessons: [] });
    expect(courseAvailability({ ...calendar, weeks: 15 })[9]?.[1]?.free).toBe(0);
  });
  it("只合并课程和周次相同的相邻两节", () => {
    expect(classBands({ ...calendar, periods: 11 }).map(row => row.period))
      .toEqual(["1", "2", "3", "4", "5–6", "7–8", "9–10", "11"]);
  });
});
