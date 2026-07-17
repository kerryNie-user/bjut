import { describe, expect, it } from "vitest";

import type { Course } from "./course.js";
import { InvalidCourseError } from "./errors.js";
import { calculateGradeSummary } from "./grade-summary.js";

function course(
  name: string,
  scoreNumeric: number | null,
  credits: number,
  inclusionStatus: Course["inclusionStatus"],
  scoreText: string | null = scoreNumeric === null ? null : String(scoreNumeric),
): Course {
  return {
    id: name,
    externalId: null,
    courseCode: null,
    name,
    termCode: "2025-2026-1",
    termName: "大一上",
    scoreNumeric,
    scoreText,
    credits,
    category: null,
    inclusionStatus,
    inclusionSource: "rule",
    source: "jwgl",
  };
}

describe("calculateGradeSummary", () => {
  it("calculates only confirmed included courses", () => {
    const summary = calculateGradeSummary([
      course("A", 90, 3, "included"),
      course("B", 100, 2, "excluded"),
      course("C", 80, 1, "pending"),
      course("D", null, 2, "included"),
    ]);

    expect(summary).toEqual({
      weightedAverage: 90,
      includedCredits: 3,
      weightedPoints: 270,
      pendingCount: 1,
    });
  });

  it("calculates every completed course when the scope is all-completed", () => {
    const summary = calculateGradeSummary([
      course("A", 90, 3, "included"),
      course("B", 100, 2, "excluded"),
      course("C", 80, 1, "pending"),
      course("D", null, 2, "included"),
    ], "all-completed");

    expect(summary).toEqual({
      weightedAverage: 550 / 6,
      includedCredits: 6,
      weightedPoints: 550,
      pendingCount: 1,
    });
  });

  it.each(["included", "all-completed"] as const)(
    "excludes pass-only grades from weighted points and credits in the %s scope",
    (scope) => {
      const summary = calculateGradeSummary([
        course("A", 90, 3, "included"),
        course("Pass", 100, 2, "included", "通过"),
      ], scope);

      expect(summary).toMatchObject({
        weightedAverage: 90,
        includedCredits: 3,
        weightedPoints: 270,
      });
    },
  );

  it("rejects a non-positive credit value", () => {
    expect(() => calculateGradeSummary([course("A", 90, 0, "included")])).toThrowError(
      InvalidCourseError,
    );
  });
});
