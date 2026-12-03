import { afterEach, describe, expect, it, vi } from "vitest";

import { getNetworkStatus, saveCredentials, startSync, syncTimetable } from "./api";
import { resetAutomaticAcademicSync } from "./academic-sync-policy";

describe("network status API", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("deduplicates simultaneous status checks during application startup", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      configured: true,
      state: "online",
      environment: "campus",
      ssid: "bjut_wifi",
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);

    const [first, second] = await Promise.all([getNetworkStatus(), getNetworkStatus()]);

    expect(first).toEqual(second);
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("academic sync retries", () => {
  afterEach(() => { resetAutomaticAcademicSync(); vi.unstubAllGlobals(); });

  it("pauses automatic timetable login after authentication failure but permits explicit retry and saved credentials", async () => {
    resetAutomaticAcademicSync();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
      if (String(input) === "/api/settings/credentials") return new Response(null, { status: 204 });
      return Response.json({ code: "AUTHENTICATION_FAILED", message: "账号暂时锁定" }, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(syncTimetable("first", { automatic: true })).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    await syncTimetable("second", { automatic: true });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/timetable/sync"))).toHaveLength(1);
    await expect(syncTimetable("second")).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    await saveCredentials("student", "fixture-password");
    await expect(syncTimetable("second", { automatic: true })).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/timetable/sync"))).toHaveLength(3);
  });

  it("coalesces simultaneous grade requests and releases failures for a manual retry", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
      await gate;
      return Response.json({ code: "AUTHENTICATION_FAILED", message: "需要重新验证" }, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const first = startSync();
    const second = startSync();
    expect(second).toBe(first);
    const outcomes = Promise.allSettled([first, second]);
    release();
    await outcomes;
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sync")).toHaveLength(1);
    await expect(startSync()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED" });
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/sync")).toHaveLength(2);
  });
});
