import { describe, expect, it } from "vitest";

import { buildServer } from "./index.js";

describe("local server", () => {
  it("reports its health", async () => {
    const app = buildServer({ databasePath: ":memory:", logger: false });
    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok" });
    await app.close();
  });
});
