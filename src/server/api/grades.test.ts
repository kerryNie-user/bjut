import { describe, expect, it } from "vitest";

import { createDatabase } from "../db/database.js";
import { buildServer } from "../index.js";

describe("grade APIs", () => {
  it("returns the Numbers dashboard baseline", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const response = await app.inject({ method: "GET", url: "/api/dashboard" });

    expect(response.statusCode).toBe(200);
    const body = response.json<{ weightedAverage: number }>();
    expect(body.weightedAverage).toBeCloseTo(91.361581920904, 12);
    expect(body).toMatchObject({
      includedCredits: 88.5,
      weightedPoints: 8085.5,
      completedCourseCount: 42,
      totalCourseCount: 53,
      pendingCount: 5,
      latestRank: { rank: 5, cohortSize: 66 },
    });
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
      url: "/api/courses/numbers%3A2024-2025-1%3A01/inclusion",
      headers: { origin: "https://example.com", "x-csrf-token": csrfToken },
      payload: { inclusionStatus: "excluded" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    await app.close();
  });

  it("records a local manual inclusion override", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "PATCH",
      url: "/api/courses/numbers%3A2024-2025-1%3A01/inclusion",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
      payload: { inclusionStatus: "excluded" },
    });

    expect(response.statusCode).toBe(204);
    const courses = await app.inject({ method: "GET", url: "/api/courses" });
    expect(
      courses.json<Array<{ id: string; inclusionStatus: string; inclusionSource: string }>>()
        .find((course) => course.id === "numbers:2024-2025-1:01"),
    ).toMatchObject({ inclusionStatus: "excluded", inclusionSource: "manual" });
    await app.close();
  });
});
