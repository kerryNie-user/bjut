import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DashboardPage } from "./DashboardPage";

describe("DashboardPage", () => {
  afterEach(() => vi.unstubAllGlobals());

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
});
