import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "../components/ToastProvider";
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

const latestCourse = {
  ...course,
  id: "jwgl:latest",
  externalId: "2025-2026-2:latest",
  courseCode: "CS202",
  name: "数据结构与算法",
  termCode: "2025-2026-2",
  termName: "2025-2026-2",
  scoreNumeric: 83,
  scoreText: "83",
};

const futureCourse = {
  ...latestCourse,
  id: "jwgl:future",
  externalId: "2026-2027-1:future",
  courseCode: "CS301",
  name: "操作系统原理",
  termCode: "2026-2027-1",
  termName: "2026-2027-1",
  scoreNumeric: 91,
  scoreText: "91",
};

const excludedLatestCourse = {
  ...latestCourse,
  id: "jwgl:excluded-latest",
  externalId: "2025-2026-2:excluded-latest",
  courseCode: "HIS101",
  name: "中共党史",
  credits: 1,
  inclusionStatus: "excluded",
};

const unscoredLatestCourse = {
  ...latestCourse,
  id: "jwgl:unscored-latest",
  externalId: "2025-2026-2:unscored-latest",
  courseCode: "LAB101",
  name: "计算机组成课设",
  scoreNumeric: null,
  scoreText: null,
  credits: 1.5,
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function renderPage() {
  return render(<ToastProvider><CoursesPage /></ToastProvider>);
}

describe("CoursesPage", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("keeps empty history usable and shows manual synchronization failures", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") return json([]);
      if (path === "/api/session") return json({ csrfToken: "0".repeat(64) });
      if (path === "/api/sync") return json({ code: "REMOTE_REQUEST_FAILED", message: "无法访问教务系统：fetch failed" }, 502);
      throw new Error(`未处理请求：${path}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    renderPage();

    expect(await screen.findByText("0 门课程")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([input]) => String(input) === "/api/sync")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("无法访问教务系统：fetch failed");
    expect(alert).toHaveClass("toast", "error");
    expect(document.querySelector(".course-feedback")).not.toBeInTheDocument();
    expect(screen.queryByText("高等数学")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => expect(
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/sync"),
    ).toHaveLength(2));
  });

  it("links to settings when manual synchronization has no credentials", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") return json([]);
      if (path === "/api/session") return json({ csrfToken: "1".repeat(64) });
      if (path === "/api/sync") return json({ code: "MISSING_CREDENTIALS", message: "尚未配置教务系统账号密码" }, 400);
      throw new Error(`未处理请求：${path}`);
    }));

    renderPage();

    await screen.findByText("0 门课程");
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("尚未配置教务系统账号密码");
    expect(screen.getByRole("link", { name: "去设置" })).toHaveAttribute("href", "/settings");
  });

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

    renderPage();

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

    renderPage();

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

    renderPage();

    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "高级语言程序设计计入状态" })).not.toBeInTheDocument();
    expect(screen.getByText("计入", { selector: ".status-text" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "新课程计入状态" }));
    fireEvent.click(screen.getByRole("option", { name: "不计入" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/courses/jwgl%3Aunknown/inclusion",
      expect.objectContaining({ method: "PATCH" }),
    ));
  });

  it("defaults to the latest semester, switches terms, and scopes search", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([course, latestCourse])));
    renderPage();

    expect(await screen.findByText("数据结构与算法")).toBeInTheDocument();
    expect(screen.queryByText("高级语言程序设计")).not.toBeInTheDocument();
    expect(screen.queryByText("全部学期")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "2024–2025 秋季，1 门课程" }));
    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    expect(screen.queryByText("数据结构与算法")).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), {
      target: { value: "数据结构" },
    });
    expect(await screen.findByText("0 门课程")).toBeInTheDocument();
    expect(screen.queryByText("数据结构与算法")).not.toBeInTheDocument();
  });

  it("does not render the weighted-only switch because it is a global setting", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([latestCourse, excludedLatestCourse, unscoredLatestCourse])));
    renderPage();

    expect(await screen.findByText("数据结构与算法")).toBeInTheDocument();
    expect(screen.getByText("中共党史")).toBeInTheDocument();
    expect(screen.getByText("计算机组成课设")).toBeInTheDocument();
    expect(screen.getByText("3 门课程")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "只看计入最终加权" })).not.toBeInTheDocument();
  });

  it("keeps the selected semester when synchronization adds a newer term", async () => {
    let courseRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") {
        courseRequests += 1;
        return json(courseRequests === 1 ? [course, latestCourse] : [course, latestCourse, futureCourse]);
      }
      if (path === "/api/session") return json({ csrfToken: "d".repeat(64) });
      if (path === "/api/sync") return json({
        id: 2,
        startedAt: "2026-07-13 10:00:00",
        finishedAt: "2026-07-13 10:00:02",
        status: "succeeded",
        fetchedCount: 3,
        insertedCount: 1,
        updatedCount: 2,
        errorCode: null,
        errorMessage: null,
      });
      throw new Error(`未处理请求：${path}`);
    }));
    renderPage();

    await screen.findByText("数据结构与算法");
    fireEvent.click(screen.getByRole("button", { name: "2024–2025 秋季，1 门课程" }));
    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));

    expect(await screen.findByText("已同步 3 门课程")).toBeInTheDocument();
    await waitFor(() => expect(courseRequests).toBe(2));
    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    expect(screen.queryByText("操作系统原理")).not.toBeInTheDocument();
  });

  it("falls back to the latest semester when the selection disappears", async () => {
    let courseRequests = 0;
    let syncRequests = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path === "/api/courses") {
        courseRequests += 1;
        if (courseRequests === 1) return json([course, latestCourse]);
        if (courseRequests === 2) return json([latestCourse]);
        return json([course, latestCourse]);
      }
      if (path === "/api/session") return json({ csrfToken: "e".repeat(64) });
      if (path === "/api/sync") {
        syncRequests += 1;
        return json({
          id: 2 + syncRequests,
          startedAt: "2026-07-13 10:00:00",
          finishedAt: "2026-07-13 10:00:02",
          status: "succeeded",
          fetchedCount: 1,
          insertedCount: 0,
          updatedCount: 1,
          errorCode: null,
          errorMessage: null,
        });
      }
      throw new Error(`未处理请求：${path}`);
    }));
    renderPage();

    await screen.findByText("数据结构与算法");
    fireEvent.click(screen.getByRole("button", { name: "2024–2025 秋季，1 门课程" }));
    expect(await screen.findByText("高级语言程序设计")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));

    await waitFor(() => expect(courseRequests).toBe(2));
    expect(await screen.findByText("数据结构与算法")).toBeInTheDocument();
    expect(screen.queryByText("高级语言程序设计")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "立即同步" }));
    await waitFor(() => expect(courseRequests).toBe(3));
    expect(await screen.findByText("数据结构与算法")).toBeInTheDocument();
    expect(screen.queryByText("高级语言程序设计")).not.toBeInTheDocument();
  });
});
