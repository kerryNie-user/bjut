import { describe, expect, it } from "vitest";

import { calculateGradeSummary, calculateSemesterSummaries } from "../../domain/grade-summary.js";
import { CourseRepository } from "../db/course-repository.js";
import { createDatabase } from "../db/database.js";
import { RankRepository } from "../db/rank-repository.js";
import { seedNumbersData } from "./seed-database.js";

describe("Numbers data migration", () => {
  it("matches the existing workbook totals", () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    const ranks = new RankRepository(database);

    expect(seedNumbersData(courses, ranks)).toBe(true);

    const allCourses = courses.list();
    const summary = calculateGradeSummary(allCourses);
    expect(allCourses).toHaveLength(53);
    expect(allCourses.filter((course) => course.scoreNumeric !== null)).toHaveLength(42);
    expect(summary.includedCredits).toBe(88.5);
    expect(summary.weightedPoints).toBe(8085.5);
    expect(summary.weightedAverage).toBeCloseTo(91.361581920904, 12);
    expect(summary.pendingCount).toBe(5);
    const semesters = calculateSemesterSummaries(allCourses);
    expect(semesters.slice(0, 4).map((semester) => semester.termName)).toEqual([
      "大一上",
      "大一下",
      "大二上",
      "大二下",
    ]);
    [92.0625, 92.1666666666667, 93.047619047619, 86.8787878787879].forEach(
      (expected, index) => expect(semesters[index]?.weightedAverage).toBeCloseTo(expected, 12),
    );
    expect(ranks.latest()).toMatchObject({ rank: 5, cohortSize: 66, termCode: "2025-2026-2" });
  });

  it("does not seed a non-empty database", () => {
    const database = createDatabase(":memory:");
    const courses = new CourseRepository(database);
    const ranks = new RankRepository(database);
    expect(seedNumbersData(courses, ranks)).toBe(true);

    expect(seedNumbersData(courses, ranks)).toBe(false);
    expect(courses.count()).toBe(53);
    expect(ranks.list()).toHaveLength(4);
  });
});
