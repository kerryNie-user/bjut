import type { Course } from "../../../src/domain/course.js";
import { isInclusionEditable } from "../../../src/domain/course-inclusion.js";
import { DataIntegrityError } from "../../../src/domain/errors.js";

export function reconcileOfficialHistory(
  existing: readonly Course[],
  official: readonly Course[],
): Course[] {
  const existingJwgl = new Map(
    existing
      .filter((course) => course.source === "jwgl" && course.externalId !== null)
      .map((course) => [course.externalId as string, course]),
  );
  const officialIds = new Set<string>();
  const reconciled = official.map<Course>((course) => {
    if (course.source !== "jwgl" || course.externalId === null) {
      throw new DataIntegrityError(`正式成绩 ${course.name} 缺少教务来源或外部 ID`);
    }
    if (officialIds.has(course.externalId)) {
      throw new DataIntegrityError(`教务成绩外部 ID 重复：${course.externalId}`);
    }
    officialIds.add(course.externalId);
    const previous = existingJwgl.get(course.externalId);
    return previous !== undefined && isInclusionEditable(course.category) && previous.inclusionSource === "manual"
      ? { ...course, inclusionStatus: previous.inclusionStatus, inclusionSource: "manual" }
      : course;
  });

  return reconciled;
}
