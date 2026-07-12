import type { Course } from "../../domain/course.js";
import { DataIntegrityError } from "../../domain/errors.js";

function normalizeName(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("zh-CN").replace(/[\s()（）\-ⅠⅡⅢⅣa-z]/g, "");
}

function lcsLength(left: string, right: string): number {
  const row = Array<number>(right.length + 1).fill(0);
  for (const leftCharacter of left) {
    let diagonal = 0;
    for (let index = 1; index <= right.length; index += 1) {
      const previous = row[index] ?? 0;
      row[index] = leftCharacter === right[index - 1]
        ? diagonal + 1
        : Math.max(previous, row[index - 1] ?? 0);
      diagonal = previous;
    }
  }
  return row[right.length] ?? 0;
}

function namesMatch(left: string, right: string): boolean {
  const normalizedLeft = normalizeName(left);
  const normalizedRight = normalizeName(right);
  const shorter = Math.min(normalizedLeft.length, normalizedRight.length);
  return shorter > 0 && lcsLength(normalizedLeft, normalizedRight) / shorter >= 0.6;
}

function scoresMatch(left: Course, right: Course): boolean {
  if (left.scoreNumeric !== null && right.scoreNumeric !== null) {
    return left.scoreNumeric === right.scoreNumeric;
  }
  return left.scoreText?.trim() === right.scoreText?.trim();
}

function isPublished(course: Course): boolean {
  return course.scoreNumeric !== null || (course.scoreText !== null && course.scoreText.trim().length > 0);
}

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
  const reconciled = official.map((course) => {
    if (course.source !== "jwgl" || course.externalId === null) {
      throw new DataIntegrityError(`正式成绩 ${course.name} 缺少教务来源或外部 ID`);
    }
    if (officialIds.has(course.externalId)) {
      throw new DataIntegrityError(`教务成绩外部 ID 重复：${course.externalId}`);
    }
    officialIds.add(course.externalId);
    const previous = existingJwgl.get(course.externalId);
    return previous === undefined
      ? course
      : {
          ...course,
          inclusionStatus: previous.inclusionStatus,
          inclusionSource: previous.inclusionSource,
        };
  });

  const consumed = new Set<string>();
  for (const numbers of existing.filter((course) => course.source === "numbers" && isPublished(course))) {
    const candidates = reconciled.filter(
      (course) =>
        !consumed.has(course.id) &&
        course.termCode === numbers.termCode &&
        course.credits === numbers.credits &&
        scoresMatch(course, numbers) &&
        namesMatch(course.name, numbers.name),
    );
    if (candidates.length === 0) {
      throw new DataIntegrityError(`Numbers 课程 ${numbers.termCode} ${numbers.name} 找不到教务成绩`);
    }
    if (candidates.length > 1) {
      throw new DataIntegrityError(`Numbers 课程 ${numbers.termCode} ${numbers.name} 存在多个教务匹配`);
    }
    const candidate = candidates[0];
    if (candidate === undefined) throw new DataIntegrityError(`课程 ${numbers.name} 匹配结果为空`);
    consumed.add(candidate.id);
    if (candidate.inclusionSource !== "manual") {
      const index = reconciled.indexOf(candidate);
      reconciled[index] = {
        ...candidate,
        inclusionStatus: numbers.inclusionStatus,
        inclusionSource: numbers.inclusionSource,
      };
    }
  }

  return reconciled;
}
