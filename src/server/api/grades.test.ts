import { describe, expect, it } from "vitest";

import type { Course } from "../../domain/course.js";
import { CourseRepository } from "../db/course-repository.js";
import { createDatabase } from "../db/database.js";
import { buildServer } from "../index.js";

describe("grade APIs", () => {
  it("starts with an empty dashboard instead of seeded data", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const dashboardResponse = await app.inject({ method: "GET", url: "/api/dashboard" });
    const coursesResponse = await app.inject({ method: "GET", url: "/api/courses" });

    expect(dashboardResponse.statusCode).toBe(200);
    expect(coursesResponse.statusCode).toBe(200);
    expect(coursesResponse.json()).toEqual([]);
    const body = dashboardResponse.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      weightedAverage: null,
      includedCredits: 0,
      weightedPoints: 0,
      completedCourseCount: 0,
      totalCourseCount: 0,
      pendingCount: 0,
      semesters: [],
      recentCourses: [],
    });
    expect(body).not.toHaveProperty("latestRank");
    await app.close();
  });

  it("returns a failed response with the database error instead of an empty list", async () => {
    const database = createDatabase(":memory:");
    const app = buildServer({ database, logger: false });
    database.exec("DROP TABLE courses");

    const response = await app.inject({ method: "GET", url: "/api/courses" });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(response.json<{ message: string }>().message).toMatch(/no such table/i);
    await app.close();
  });

  it("rejects a mutating request from a non-local origin", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "PATCH",
      url: "/api/courses/missing/inclusion",
      headers: { origin: "https://example.com", "x-csrf-token": csrfToken },
      payload: { inclusionStatus: "excluded" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    await app.close();
  });

  it("rejects fixed categories and records unknown category decisions", async () => {
    const database = createDatabase(":memory:");
    const repository = new CourseRepository(database);
    const fixed: Course = {
      id: "fixed",
      externalId: "fixed",
      courseCode: "CS101",
      name: "高级语言程序设计",
      termCode: "2024-2025-1",
      termName: "2024-2025-1",
      scoreNumeric: 100,
      scoreText: "100",
      credits: 3.5,
      category: "学科基础必修课",
      inclusionStatus: "included",
      inclusionSource: "rule",
      source: "jwgl",
    };
    const unknown: Course = {
      ...fixed,
      id: "unknown",
      externalId: "unknown",
      courseCode: "NEW101",
      name: "新课程",
      category: "新课程类别",
      inclusionStatus: "pending",
    };
    repository.upsertMany([fixed, unknown]);
    const app = buildServer({ database, logger: false });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const headers = { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken };
    const fixedResponse = await app.inject({
      method: "PATCH",
      url: "/api/courses/fixed/inclusion",
      headers,
      payload: { inclusionStatus: "excluded" },
    });
    expect(fixedResponse.statusCode).toBe(400);
    expect(fixedResponse.json()).toMatchObject({
      code: "INVALID_COURSE",
      message: expect.stringMatching(/课程类别固定/),
    });

    const unknownResponse = await app.inject({
      method: "PATCH",
      url: "/api/courses/unknown/inclusion",
      headers,
      payload: { inclusionStatus: "excluded" },
    });
    expect(unknownResponse.statusCode).toBe(204);
    expect(repository.list().find((course) => course.id === "unknown")).toMatchObject({
      inclusionStatus: "excluded",
      inclusionSource: "manual",
    });
    await app.close();
  });

  it("exports course CSV without internal source metadata", async () => {
    const database = createDatabase(":memory:");
    const repository = new CourseRepository(database);
    repository.upsertMany([{
      id: "course",
      externalId: "course",
      courseCode: "CS101",
      name: "高级语言程序设计",
      termCode: "2024-2025-1",
      termName: "2024-2025-1",
      scoreNumeric: 100,
      scoreText: "100",
      credits: 3.5,
      category: "学科基础必修课",
      inclusionStatus: "included",
      inclusionSource: "rule",
      source: "jwgl",
    }]);
    const app = buildServer({ database, logger: false });

    const response = await app.inject({ method: "GET", url: "/api/export/courses.csv" });

    expect(response.statusCode).toBe(200);
    expect(response.body.split("\n")[0]).toBe("\uFEFF学期,课程代码,课程,成绩,学分,计入状态");
    expect(response.body).not.toContain("来源");
    expect(response.body).not.toContain("jwgl");
    await app.close();
  });
});
