import { describe, expect, it, vi } from "vitest";

import { buildServer } from "../index.js";

describe("network APIs", () => {
  it("returns current network state without secrets", async () => {
    const network = {
      status: vi.fn(async () => ({ configured: true, state: "captive" as const, environment: "dorm" as const, ssid: "bjut-sushe-5G-pFp4" })),
      login: vi.fn(),
    };
    const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });

    const response = await app.inject({ method: "GET", url: "/api/network" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ configured: true, state: "captive", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" });
    await app.close();
  });

  it("runs network login only for a local CSRF-protected request", async () => {
    const network = {
      status: vi.fn(),
      login: vi.fn(async () => ({
        success: true,
        state: "online" as const,
        environment: "campus" as const,
        message: "校园网认证成功。",
      })),
    };
    const app = buildServer({ databasePath: ":memory:", logger: false, networkService: network });
    const session = await app.inject({ method: "GET", url: "/api/session" });
    const { csrfToken } = session.json<{ csrfToken: string }>();

    const response = await app.inject({
      method: "POST",
      url: "/api/network/login",
      headers: { origin: "http://127.0.0.1:4318", "x-csrf-token": csrfToken },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, state: "online" });
    expect(network.login).toHaveBeenCalledOnce();
    await app.close();
  });
});
