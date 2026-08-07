import { describe, expect, it } from "vitest";

import type { Course } from "../../domain/course.js";
import { CourseRepository } from "../db/course-repository.js";
import { createDatabase } from "../db/database.js";
import { SettingsRepository } from "../db/settings-repository.js";
import { buildServer } from "../index.js";

describe("grade APIs", () => {
  it("keeps history reads available through the Windows platform boundary", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, platform: "win32" });

    const dashboard = await app.inject({ method: "GET", url: "/api/dashboard" });
    const settings = await app.inject({ method: "GET", url: "/api/settings" });
    const network = await app.inject({ method: "GET", url: "/api/network" });

    expect(dashboard.statusCode).toBe(200);
    expect(settings.statusCode).toBe(200);
    expect(network.statusCode).toBe(200);
    expect(network.json()).toEqual({ configured: false, state: "unknown", environment: "unknown", ssid: null });

    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();
    const headers = { origin: "http://127.0.0.1:4319", "x-csrf-token": csrfToken };
    const credentials = await app.inject({
      method: "PUT",
      url: "/api/settings/credentials",
      headers,
      payload: { username: "student", password: "secret" },
    });
    const networkLogin = await app.inject({ method: "POST", url: "/api/network/login", headers });
    const restart = await app.inject({ method: "POST", url: "/api/settings/restart", headers });

    for (const response of [credentials, networkLogin, restart]) {
      expect(response.statusCode).toBe(501);
      expect(response.json()).toMatchObject({ code: "PLATFORM_UNSUPPORTED" });
    }
    await app.close();
  });

  it("rejects reads through an unknown host", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });

    const response = await app.inject({ method: "GET", url: "/api/session", headers: { host: "attacker.example" } });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN_HOST" });
    await app.close();
  });

  it("accepts the new root-owned domain before the process restarts", async () => {
    let activeDomain = "bjut.com";
    const app = buildServer({ databasePath: ":memory:", logger: false, activeLocalDomain: () => activeDomain });
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "bjut.com" } })).statusCode).toBe(200);

    activeDomain = "grades.bjut.local";

    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "grades.bjut.local" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/health", headers: { host: "bjut.com" } })).statusCode).toBe(403);
    await app.close();
  });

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

  it("accepts a mutating request when the custom HTTP origin matches the host", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false, activeLocalDomain: "grades.bjut.local" });
    const session = await app.inject({ method: "GET", url: "/api/session", headers: { host: "grades.bjut.local" } });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "PATCH",
      url: "/api/courses/missing/inclusion",
      headers: { origin: "http://grades.bjut.local", host: "grades.bjut.local", "x-csrf-token": csrfToken },
      payload: { inclusionStatus: "excluded" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "DATA_INTEGRITY" });
    await app.close();
  });

  it("rejects a matching attacker origin and host", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "PATCH",
      url: "/api/courses/missing/inclusion",
      headers: { origin: "http://attacker.example", host: "attacker.example", "x-csrf-token": csrfToken },
      payload: { inclusionStatus: "excluded" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN_HOST" });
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

  it("applies the weighted-only setting to course history and dashboard views", async () => {
    const database = createDatabase(":memory:");
    const repository = new CourseRepository(database);
    repository.upsertMany([
      {
        id: "included",
        externalId: "included",
        courseCode: "CS101",
        name: "数据结构",
        termCode: "2025-2026-1",
        termName: "2025-2026-1",
        scoreNumeric: 90,
        scoreText: "90",
        credits: 3,
        category: "学科基础必修课",
        inclusionStatus: "included",
        inclusionSource: "rule",
        source: "jwgl",
      },
      {
        id: "excluded",
        externalId: "excluded",
        courseCode: "HIS101",
        name: "中共党史",
        termCode: "2025-2026-1",
        termName: "2025-2026-1",
        scoreNumeric: 98,
        scoreText: "98",
        credits: 1,
        category: "通识教育选修课",
        inclusionStatus: "excluded",
        inclusionSource: "rule",
        source: "jwgl",
      },
      {
        id: "unscored",
        externalId: "unscored",
        courseCode: "LAB101",
        name: "课程设计",
        termCode: "2025-2026-1",
        termName: "2025-2026-1",
        scoreNumeric: null,
        scoreText: null,
        credits: 1,
        category: "实践环节必修课",
        inclusionStatus: "included",
        inclusionSource: "rule",
        source: "jwgl",
      },
    ]);
    const settings = new SettingsRepository(database);
    const app = buildServer({ database, logger: false });

    const allDashboardResponse = await app.inject({ method: "GET", url: "/api/dashboard" });
    expect(allDashboardResponse.statusCode).toBe(200);
    expect(allDashboardResponse.json()).toMatchObject({
      weightedAverage: 92,
      includedCredits: 4,
      weightedPoints: 368,
      completedCourseCount: 2,
      totalCourseCount: 3,
    });

    settings.setBoolean("weighted_only", true);

    const coursesResponse = await app.inject({ method: "GET", url: "/api/courses" });
    expect(coursesResponse.statusCode).toBe(200);
    expect(coursesResponse.json<Array<{ name: string }>>().map((course) => course.name)).toEqual(["数据结构"]);

    const dashboardResponse = await app.inject({ method: "GET", url: "/api/dashboard" });
    expect(dashboardResponse.statusCode).toBe(200);
    expect(dashboardResponse.json()).toMatchObject({
      weightedAverage: 90,
      includedCredits: 3,
      completedCourseCount: 1,
      totalCourseCount: 1,
      pendingCount: 0,
      recentCourses: [{ name: "数据结构" }],
    });
    await app.close();
  });
});
