import { afterEach, describe, expect, it, vi } from "vitest";

import { getExams, getNetworkStatus, getSyncProgress, saveCredentials, startSync, syncExams, syncTimetable } from "./api";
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

  it("queues exams behind the timetable, coalesces repeated requests and allows a manual refresh", async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const term = "2025-2026-2";
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
      if (input === "/api/timetable/sync") await gate;
      if (init?.method === "POST") return new Response(null, { status: 204 });
      return Response.json({ currentTerm: term, terms: [term], termCode: term, checkedAt: null, exams: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const timetable = syncTimetable(undefined, { automatic: true });
    const exam = syncExams(term, { automatic: true });
    expect(syncExams(term)).toBe(exam);
    const calls = () => fetchMock.mock.calls.filter(([url]) => url === "/api/exams/sync?term=" + term);
    expect(calls()).toHaveLength(0);
    finish();
    await Promise.all([exam, timetable]);
    await syncExams(term, { automatic: true });
    expect(calls()).toHaveLength(1);
    expect(new Headers(calls()[0]?.[1]?.headers).has("x-csrf-token")).toBe(true);
    await syncExams(term);
    expect(calls()).toHaveLength(2);
    expect((await getExams(term)).termCode).toBe(term);
  });

  it("queues the new timetable term instead of dropping it during another academic refresh", async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      if (input === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
      calls.push(String(input));
      if (calls.length === 1) await gate;
      return new Response(null, { status: 204 });
    });
    const first = syncExams(undefined, { automatic: true });
    const next = syncTimetable("2026-2027-1", { automatic: true });
    release();
    await Promise.all([first, next]);
    expect(calls).toEqual(["/api/exams/sync", "/api/timetable/sync?term=2026-2027-1"]);
  });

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
    await syncExams(undefined, { automatic: true });
    expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/exams/"))).toBe(false);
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

  it("waits for the startup scheduler probe before requesting a second automatic refresh", async () => {
    const fetchMock = vi.fn(async () => Response.json({
      id: "first", running: true, current: "课表", total: 3, completed: 0,
      failed: [], attention: false, finished: 0, updated: [],
    }));
    vi.stubGlobal("fetch", fetchMock);
    const probe = getSyncProgress();
    expect(getSyncProgress()).toBe(probe);
    await Promise.all([probe, syncTimetable(undefined, { automatic: true }), syncExams(undefined, { automatic: true })]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
