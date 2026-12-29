import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";

describe("application shell", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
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

    expect(await screen.findByRole("heading", { name: "考试安排" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "考试安排" })).toHaveAttribute("aria-current", "page");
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
