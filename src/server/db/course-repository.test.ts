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

  it("atomically replaces transitional history with official grades", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));
    repository.upsertMany([
      course({ externalId: null, courseCode: null }),
      course({ id: "stale", externalId: "stale", courseCode: "OLD", name: "旧教务课程", source: "jwgl" }),
      course({ id: "csv", externalId: "csv", courseCode: "CSV", name: "CSV 课程", source: "csv" }),
    ]);
    const official = course({
      id: "jwgl:official",
      externalId: "official",
      courseCode: "MATH101",
      name: "高等数学(工)-1",
      source: "jwgl",
    });

    expect(repository.replaceAuthoritativeHistory([official])).toEqual({ inserted: 1, updated: 0 });
    expect(repository.list().map((item) => item.source).sort()).toEqual(["csv", "jwgl"]);
    expect(repository.list()).toContainEqual(official);
  });

  it("rolls back authoritative replacement when an official row conflicts", () => {
    const repository = new CourseRepository(createDatabase(":memory:"));
    const original = course({ externalId: null, courseCode: null });
    repository.upsertMany([original]);
    const official = course({ id: "jwgl:official", externalId: "official", source: "jwgl" });

    expect(() => repository.replaceAuthoritativeHistory([
      official,
      { ...official, id: "jwgl:duplicate", externalId: "duplicate" },
    ])).toThrow();
    expect(repository.list()).toEqual([original]);
  });
});
