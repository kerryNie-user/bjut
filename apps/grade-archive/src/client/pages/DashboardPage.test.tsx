import { cleanup, screen } from "@testing-library/react";
import { renderWithToast as render } from "../test-render";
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

    expect((await screen.findAllByRole("alert")).some(el => el.classList.contains("toast") && el.textContent?.includes("数据库读取失败"))).toBe(true);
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
      }), { status: 200, headers: { "content-type": "application/json" } })),
    );

    render(<DashboardPage />);

    expect(await screen.findByText("全部课程加权")).toBeInTheDocument();
    expect(screen.getByText("参与计算学分")).toBeInTheDocument();
    expect(screen.queryByText(/未纳入已确认加权/)).not.toBeInTheDocument();
  });

  it.each([false, true])("explains an empty calculation scope (weightedOnly=%s)", async (weightedOnly) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      weightedOnly, weightedAverage: null, includedCredits: 0, weightedPoints: 0,
      pendingCount: 0, completedCourseCount: 0, totalCourseCount: 0,
      semesters: [],
    }), { status: 200, headers: { "content-type": "application/json" } })));

    render(<DashboardPage />);

    expect(await screen.findByText(weightedOnly ? "暂无计入加权的课程" : "暂无课程")).toBeInTheDocument();
    expect(screen.getByText("学期成绩趋势")).toBeVisible();
    expect(screen.getByText("学期摘要")).toBeVisible();
    expect(screen.getByRole("link", {
      name: weightedOnly ? "调整计算范围" : "配置账号",
    })).toHaveAttribute("href", weightedOnly ? "/settings" : "/settings#account-academic");
    expect(screen.queryByText("0.00")).not.toBeInTheDocument();
  });
});
