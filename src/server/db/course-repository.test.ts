import { describe, expect, it } from "vitest";

import type { Course } from "../../domain/course.js";
import { createDatabase } from "./database.js";
import { CourseRepository } from "./course-repository.js";

function course(overrides: Partial<Course> = {}): Course {
  return {
    id: "course-1",
    externalId: "external-1",
    courseCode: "CS101",
    name: "高级语言程序设计",
    termCode: "2024-2025-1",
    termName: "大一上",
    scoreNumeric: 90,
    scoreText: "90",
    credits: 3.5,
    category: "专业必修",
    inclusionStatus: "included",
    inclusionSource: "numbers_import",
    source: "numbers",
    ...overrides,
  };
}

describe("CourseRepository", () => {
  it("updates a repeated external course without duplicating it", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));

    repository.upsertMany([course()]);
    repository.upsertMany([course({ id: "another-local-id", scoreNumeric: 95, scoreText: "95" })]);

    expect(repository.list()).toHaveLength(1);
    expect(repository.list()[0]?.scoreNumeric).toBe(95);
  });

  it("rolls back the complete batch when one course is invalid", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));

    expect(() => repository.upsertMany([course(), course({ id: "bad", externalId: "bad", name: "" })]))
      .toThrow();
    expect(repository.list()).toEqual([]);
  });

  it("does not replace a manual inclusion decision", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));
    repository.upsertMany([
      course({ inclusionStatus: "excluded", inclusionSource: "manual" }),
    ]);

    repository.upsertMany([
      course({ inclusionStatus: "included", inclusionSource: "rule", source: "jwgl" }),
    ]);

    expect(repository.list()[0]).toMatchObject({
      inclusionStatus: "excluded",
      inclusionSource: "manual",
    });
  });

  it("does not replace a confirmed Numbers decision with a pending import", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));
    repository.upsertMany([course({ inclusionStatus: "excluded", inclusionSource: "numbers_import" })]);

    repository.upsertMany([
      course({ inclusionStatus: "pending", inclusionSource: "rule", source: "excel" }),
    ]);

    expect(repository.list()[0]).toMatchObject({
      inclusionStatus: "excluded",
      inclusionSource: "numbers_import",
    });
  });
});
