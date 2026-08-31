import { describe, expect, it, vi } from "vitest";

import { runStartupCheck } from "./startup";

describe("runStartupCheck", () => {
  it("checks networking before synchronizing grades", async () => {
    const order: string[] = [];
    const result = await runStartupCheck({
      getNetworkStatus: vi.fn(async () => {
        order.push("status");
        return { configured: true, state: "captive" as const, environment: "campus" as const, ssid: "bjut_wifi" };
      }),
      loginNetwork: vi.fn(async () => {
        order.push("login");
        return { success: true, state: "online" as const, environment: "campus" as const, message: "校园网认证成功。" };
      }),
      startSync: vi.fn(async () => {
        order.push("sync");
        return { fetchedCount: 42 };
      }),
    });

    expect(order).toEqual(["status", "login", "sync"]);
    expect(result.fetchedCount).toBe(42);
  });

  it("skips authentication when already online", async () => {
    const loginNetwork = vi.fn();
    await runStartupCheck({
      getNetworkStatus: vi.fn(async () => ({
        configured: true,
        state: "online" as const,
        environment: "unknown" as const,
        ssid: "Personal Hotspot",
      })),
      loginNetwork,
      startSync: vi.fn(async () => ({ fetchedCount: 42 })),
    });

    expect(loginNetwork).not.toHaveBeenCalled();
  });

  it("does not check grades after a failed network login", async () => {
    const startSync = vi.fn();
    await expect(runStartupCheck({
      getNetworkStatus: vi.fn(async () => ({
        configured: true,
        state: "captive" as const,
        environment: "campus" as const,
        ssid: "bjut_wifi",
      })),
      loginNetwork: vi.fn(async () => ({
        success: false,
        state: "captive" as const,
        environment: "campus" as const,
        code: "request_failed",
        message: "校园网认证失败。",
      })),
      startSync,
    })).rejects.toMatchObject({ code: "request_failed" });
    expect(startSync).not.toHaveBeenCalled();
  });
});
