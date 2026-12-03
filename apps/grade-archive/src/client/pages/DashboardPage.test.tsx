import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DashboardPage } from "./DashboardPage";

describe("DashboardPage", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("shows the API error instead of empty metrics", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ code: "INTERNAL_ERROR", message: "数据库读取失败" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        }),
      ),
    );

    render(<DashboardPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("数据库读取失败");
    expect(screen.queryByText("0.00")).not.toBeInTheDocument();
  });

  it("shows the all-course calculation scope when weighted-only is disabled", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({
        weightedOnly: false,
        weightedAverage: 92,
        includedCredits: 4,
        weightedPoints: 368,
        pendingCount: 1,
        completedCourseCount: 2,
        totalCourseCount: 3,
        semesters: [],
        recentCourses: [],
      }), { status: 200, headers: { "content-type": "application/json" } })),
    );

    render(<DashboardPage />);

    expect(await screen.findByText("全部已有成绩课程")).toBeInTheDocument();
    expect(screen.getByText("全部课程加权")).toBeInTheDocument();
    expect(screen.getByText("参与计算学分")).toBeInTheDocument();
    expect(screen.queryByText(/未纳入已确认加权/)).not.toBeInTheDocument();
  });

  it.each([false, true])("explains an empty calculation scope (weightedOnly=%s)", async (weightedOnly) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      weightedOnly, weightedAverage: null, includedCredits: 0, weightedPoints: 0,
      pendingCount: 0, completedCourseCount: 0, totalCourseCount: 0,
      semesters: [], recentCourses: [],
    }), { status: 200, headers: { "content-type": "application/json" } })));

    render(<DashboardPage />);

    expect(await screen.findByRole("heading", {
      name: weightedOnly ? "当前计算范围暂无课程" : "从第一份成绩开始",
    })).toBeInTheDocument();
    expect(screen.getByRole("link", {
      name: weightedOnly ? "调整计算范围" : "配置账号或导入成绩",
    })).toHaveAttribute("href", "/settings");
    expect(screen.queryByText("0.00")).not.toBeInTheDocument();
  });
});
