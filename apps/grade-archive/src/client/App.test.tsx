import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";

describe("application shell", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState({}, "", "/");
  });

  it("shows the grade archive name", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "成绩档案" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "同步记录" })).not.toBeInTheDocument();
  });

  it("redirects the retired sync route to course history", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    })));
    window.history.replaceState({}, "", "/sync");

    render(<App />);

    expect(await screen.findByRole("heading", { name: "课程历史" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/courses");
  });
});
