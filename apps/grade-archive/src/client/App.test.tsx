import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import * as api from "./api";
import { AppStartup } from "./components/AppStartup";
import { ToastProvider, useToast } from "./components/ui";
import { onRefresh, SYNC_EVENT } from "./startup";

describe("application shell", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("返回标签页补读已同步的数据，不重播旧通知或保留重启前的进度", async () => {
    const status = { id: "", running: false, current: "", total: 0, completed: 0, finished: 0, failed: [], attention: false };
    const probe = vi.spyOn(api, "getSyncProgress").mockResolvedValue(status);
    const reload = vi.fn();
    const stop = onRefresh("Timetable", reload);
    try {
      const { result } = renderHook(useToast, {
        wrapper: ({ children }) => <ToastProvider><AppStartup />{children}</ToastProvider>,
      });
      await act(async () => {});
      const resume = async (report: api.SyncProgress) => {
        probe.mockResolvedValue(report);
        await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      };
      const done = { ...status, id: "yesterday", finished: 1, total: 2, completed: 2, updated: ["Timetable"] };
      await resume(done);
      await resume(done);
      expect(reload).toHaveBeenCalledOnce();
      expect(result.current.snapshot()).toHaveLength(0);
      const automatic = { ...status, id: "today", current: "课表", total: 2, running: true };
      await resume(automatic);
      expect(result.current.snapshot()).toHaveLength(0);
      const finished = Math.floor(Date.now() / 1000);
      await resume({ ...done, id: automatic.id, finished });
      expect(reload).toHaveBeenCalledTimes(2);
      expect(result.current.snapshot()).toHaveLength(0);
      await resume({ ...done, id: "failure", finished, failed: ["邮箱"] });
      expect(result.current.snapshot()[0]?.kind).toBe("error");
      const manual = { ...automatic, id: "manual" };
      probe.mockResolvedValue(manual);
      await act(async () => { window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: manual })); });
      expect(result.current.snapshot()[0]?.kind).toBe("loading");
      await resume(status);
      expect(result.current.snapshot()).toHaveLength(0);
    } finally {
      stop();
      probe.mockRestore();
    }
  });

  it("shows the BJUT brand and current online status", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/network")) {
        return new Response(JSON.stringify({
          configured: true,
          state: "online",
          environment: "dorm",
          ssid: "bjut-sushe-5G-pFp4",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "BJUT" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("status", { name: "网络状态" })).toHaveTextContent("已联网"));
    expect(screen.getByRole("status", { name: "网络状态" })).toHaveAttribute("data-tone", "online");
    expect(screen.queryByRole("link", { name: "同步记录" })).not.toBeInTheDocument();
  });

  it("redirects the retired sync route to course history", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    })));
    window.history.replaceState({}, "", "/sync");

    render(<App />);

    expect(await screen.findByRole("heading", { name: "成绩明细" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/courses");
  });

  it("restores the exam schedule and highlights its navigation link", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "/exams", setItem: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/session") return Response.json({ csrfToken: "x".repeat(32) });
      if (path.startsWith("/api/exams")) return Response.json({
        currentTerm: "2026-2027-1",
        terms: ["2026-2027-1"],
        termCode: "2026-2027-1",
        checkedAt: "2026-12-02T05:00:00Z",
        exams: [],
      });
      return Response.json([]);
    }));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "课表" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "课表" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "考试安排" })).toHaveAttribute("aria-pressed", "true");
    expect(await screen.findByRole("region", { name: "考试安排" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/exams");
  });

  it("restores the MY mailbox and highlights its navigation link", async () => {
    vi.stubGlobal("localStorage", { getItem: () => "/mail", setItem: vi.fn() });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));

    render(<App />);

    expect(await screen.findByRole("heading", { name: "MY 邮箱" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "邮箱" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("region", { name: "我的邮箱" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/mail");
  });
});
