import { describe, expect, it } from "vitest";

import type { Course } from "../../domain/course.js";
import { reconcileOfficialHistory } from "./grade-reconciler.js";

function course(overrides: Partial<Course> = {}): Course {
  return {
    id: "jwgl:2024-2025-2:42",
    externalId: "2024-2025-2:42",
    courseCode: "MATH102",
    name: "高等数学(工)-2",
    termCode: "2024-2025-2",
    termName: "2024-2025-2",
    scoreNumeric: 94,
    scoreText: "94",
    credits: 5.5,
    category: "公共基础必修课",
    inclusionStatus: "pending",
    inclusionSource: "rule",
    source: "jwgl",
    ...overrides,
  };
}

describe("reconcileOfficialHistory", () => {
  it("moves a unique Numbers decision to the official grade", () => {
    const numbers = course({
      id: "numbers:2024-2025-2:01",
      externalId: null,
      courseCode: null,
      name: "高等数学",
      termName: "大一下",
      inclusionStatus: "included",
      inclusionSource: "numbers_import",
      source: "numbers",
    });
    const future = course({
      id: "numbers:2026-2027-1:01",
      externalId: null,
      courseCode: null,
      name: "操作系统原理",
      termCode: "2026-2027-1",
      termName: "大三上",
      scoreNumeric: null,
      scoreText: null,
      credits: 3,
      inclusionStatus: "included",
      inclusionSource: "numbers_import",
      source: "numbers",
    });
    const official = course();

    expect(reconcileOfficialHistory([numbers, future, official], [official])).toEqual([
      { ...official, inclusionStatus: "included", inclusionSource: "numbers_import" },
    ]);
  });

  it("keeps an existing manual JWGL decision", () => {
    const numbers = course({
      id: "numbers:2024-2025-2:01",
      externalId: null,
      courseCode: null,
      name: "高等数学",
      inclusionStatus: "included",
      inclusionSource: "numbers_import",
      source: "numbers",
    });
    const existing = course({ inclusionStatus: "excluded", inclusionSource: "manual" });

    expect(reconcileOfficialHistory([numbers, existing], [course()])).toEqual([
      { ...course(), inclusionStatus: "excluded", inclusionSource: "manual" },
    ]);
  });

  it("rejects an ambiguous Numbers match", () => {
    const numbers = course({
      id: "numbers:english",
      externalId: null,
      courseCode: null,
      name: "大学英语",
      scoreNumeric: 90,
      scoreText: "90",
      credits: 4,
      source: "numbers",
    });
    const candidates = [
      course({ id: "jwgl:english:1", externalId: "english:1", name: "大学英语（综合）", scoreNumeric: 90, scoreText: "90", credits: 4 }),
      course({ id: "jwgl:english:2", externalId: "english:2", name: "大学英语（高级）", scoreNumeric: 90, scoreText: "90", credits: 4 }),
    ];

    expect(() => reconcileOfficialHistory([numbers], candidates)).toThrowError(/存在多个教务匹配/);
  });

  it("rejects a scored Numbers course without an official grade", () => {
    const numbers = course({
      id: "numbers:missing",
      externalId: null,
      courseCode: null,
      name: "不存在的课程",
      source: "numbers",
    });

    expect(() => reconcileOfficialHistory([numbers], [])).toThrowError(/找不到教务成绩/);
  });
});
