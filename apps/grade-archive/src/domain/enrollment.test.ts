import { describe, expect, it } from "vitest";
import { courseAvailability, type EnrollmentSchedule } from "./enrollment.js";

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
  it("空闲恰好一半归黄色，同一周只计一次", () => {
    const grid = courseAvailability(calendar);
    expect(grid).toHaveLength(12);
    expect(grid[0]).toHaveLength(7);
    expect(grid[0]?.[4]).toEqual({ free: 8, tone: "partial", names: ["甲（1–8 周）"] });
    expect(grid[1]?.[4]).toEqual({ free: 7, tone: "busy", names: ["甲（1–8 周）", "乙（6–9 周）"] });
    expect(grid[2]?.[4]?.free).toBe(12);
    expect(grid[8]?.[1]?.free).toBe(0);
    expect(grid[9]?.[1]?.tone).toBe("busy");
    expect(grid[11]?.[6]).toEqual({free:16, tone:"free", names:[]});
  });
  it("按当前学期的周数判定，奇数周不向下取整", () => {
    const grid = courseAvailability({ ...calendar, weeks: 15 });
    expect(grid[0]?.[4]).toMatchObject({free:7, tone:"busy"});
    expect(grid[9]?.[1]?.free).toBe(0);
  });
});
