import { describe, expect, it } from "vitest";

import type { Course } from "../../../src/domain/course.js";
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
  it("keeps an existing manual decision for an unknown category", () => {
    const existing = course({
      category: "新课程类别",
      inclusionStatus: "excluded",
      inclusionSource: "manual",
    });
    const official = course({ category: "新课程类别" });

    expect(reconcileOfficialHistory([existing], [official])).toEqual([
      { ...official, inclusionStatus: "excluded", inclusionSource: "manual" },
    ]);
  });

  it("rejects duplicate official external IDs", () => {
    const official = course();
    expect(() => reconcileOfficialHistory([], [official, { ...official, id: "duplicate" }]))
      .toThrowError(/外部 ID 重复/);
  });
});
