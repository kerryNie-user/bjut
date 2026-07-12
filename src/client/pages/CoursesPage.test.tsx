import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CoursesPage } from "./CoursesPage";

const course = {
  id: "jwgl:course",
  externalId: "2024-2025-1:course",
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

const unknownCourse = {
  ...course,
  id: "jwgl:unknown",
  externalId: "2024-2025-1:unknown",
  courseCode: "NEW101",
  name: "新课程",
  category: "新课程类别",
  inclusionStatus: "pending",
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("CoursesPage", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("hides source and reloads courses after manual synchronization", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") return json([course]);
      if (path === "/api/session") return json({ csrfToken: "a".repeat(64) });
      if (path === "/api/sync") return json({
        id: 1,
        startedAt: "2026-07-12 10:00:00",
        finishedAt: "2026-07-12 10:00:02",
        status: "succeeded",
        fetchedCount: 1,
        insertedCount: 0,
        updatedCount: 1,
        errorCode: null,
        errorMessage: null,
      });
      throw new Error(`未处理请求：${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CoursesPage />);

    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    expect(screen.queryByText("来源")).not.toBeInTheDocument();
    expect(screen.queryByText("jwgl")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    expect(await screen.findByText("已同步 1 门课程")).toBeInTheDocument();
    await waitFor(() => expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/courses"),
    ).toHaveLength(2));
  });

  it("shows synchronization failures without hiding courses", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") return json([course]);
      if (path === "/api/session") return json({ csrfToken: "b".repeat(64) });
      if (path === "/api/sync") {
        return json({ code: "REMOTE_REQUEST_FAILED", message: "无法访问教务系统" }, 502);
      }
      throw new Error(`未处理请求：${path}`);
    }));

    render(<CoursesPage />);

    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("无法访问教务系统");
    expect(screen.getByText("高级语言程序设计")).toBeInTheDocument();
  });

  it("only allows unknown categories to change inclusion", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") return json([course, unknownCourse]);
      if (path === "/api/session") return json({ csrfToken: "c".repeat(64) });
      if (path === "/api/courses/jwgl%3Aunknown/inclusion") return new Response(null, { status: 204 });
      throw new Error(`未处理请求：${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CoursesPage />);

    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "高级语言程序设计计入状态" })).not.toBeInTheDocument();
    expect(screen.getByText("计入", { selector: ".status-text" })).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "新课程计入状态" }), {
      target: { value: "excluded" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/courses/jwgl%3Aunknown/inclusion",
      expect.objectContaining({ method: "PATCH" }),
    ));
  });
});
