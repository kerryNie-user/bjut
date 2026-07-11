import type { Course } from "./course.js";
import { InvalidCourseError } from "./errors.js";

export interface GradeSummary {
  readonly weightedAverage: number | null;
  readonly includedCredits: number;
  readonly weightedPoints: number;
  readonly pendingCount: number;
}

export function calculateGradeSummary(courses: readonly Course[]): GradeSummary {
  let includedCredits = 0;
  let weightedPoints = 0;
  let pendingCount = 0;

  for (const course of courses) {
    if (course.credits <= 0) {
      throw new InvalidCourseError(course.id, "学分必须大于 0");
    }
    if (course.inclusionStatus === "pending") {
      pendingCount += 1;
    }
    if (course.inclusionStatus !== "included" || course.scoreNumeric === null) {
      continue;
    }
    includedCredits += course.credits;
    weightedPoints += course.scoreNumeric * course.credits;
  }

  return {
    weightedAverage: includedCredits === 0 ? null : weightedPoints / includedCredits,
    includedCredits,
    weightedPoints,
    pendingCount,
  };
}
