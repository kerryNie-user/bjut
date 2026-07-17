import type { Course } from "./course.js";
import { InvalidCourseError } from "./errors.js";

export interface GradeSummary {
  readonly weightedAverage: number | null;
  readonly includedCredits: number;
  readonly weightedPoints: number;
  readonly pendingCount: number;
}

export interface SemesterSummary extends GradeSummary {
  readonly termCode: string;
  readonly termName: string;
  readonly completedCourseCount: number;
  readonly totalCourseCount: number;
}

export type CalculationScope = "all-completed" | "included";

export function calculateGradeSummary(courses: readonly Course[], scope: CalculationScope = "included"): GradeSummary {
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
    const isPassOnly = course.scoreText?.trim() === "通过";
    if (course.scoreNumeric === null || isPassOnly || (scope === "included" && course.inclusionStatus !== "included")) {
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

export function calculateSemesterSummaries(
  courses: readonly Course[],
  scope: CalculationScope = "included",
): SemesterSummary[] {
  const grouped = new Map<string, Course[]>();
  for (const course of courses) {
    const group = grouped.get(course.termCode);
    if (group === undefined) {
      grouped.set(course.termCode, [course]);
    } else {
      group.push(course);
    }
  }

  return [...grouped.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([termCode, termCourses]) => ({
      termCode,
      termName: termCourses[0]?.termName ?? termCode,
      completedCourseCount: termCourses.filter((course) => course.scoreNumeric !== null).length,
      totalCourseCount: termCourses.length,
      ...calculateGradeSummary(termCourses, scope),
    }));
}
