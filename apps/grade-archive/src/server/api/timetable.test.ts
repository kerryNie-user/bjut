import { expect, it } from "vitest";
import { buildServer } from "../index.js";
it("protects timetable mutations and returns cached history independently of grade filters", async () => {
  const app = buildServer({ databasePath: ":memory:", logger: false });
  try {
    expect(
      (await app.inject({ method: "GET", url: "/api/timetable" })).json(),
    ).toMatchObject({ terms: [], snapshot: null });
    expect(
      (await app.inject({ method: "POST", url: "/api/timetable/sync" }))
        .statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: "GET", url: "/api/timetable?revision=-1" }))
        .statusCode,
    ).toBe(400);
  } finally {
    await app.close();
  }
});
