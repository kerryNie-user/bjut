import type { Course, InclusionStatus } from "./course.js";

const includedCategories = new Set([
  "公共基础必修课",
  "学科基础必修课",
  "实践环节必修课",
  "专业选修课",
]);

const excludedCategories = new Set([
  "通识教育选修课",
  "校选修课",
  "自主课程",
]);

export function inclusionStatusForCategory(category: string | null): InclusionStatus {
  if (category !== null && includedCategories.has(category)) return "included";
  if (category !== null && excludedCategories.has(category)) return "excluded";
  return "pending";
}

export function isInclusionEditable(category: string | null): boolean {
  return inclusionStatusForCategory(category) === "pending";
}

export function countsTowardFinalWeighted(course: Pick<Course, "inclusionStatus" | "scoreNumeric">): boolean {
  return course.inclusionStatus === "included" && course.scoreNumeric !== null;
}
