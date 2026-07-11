import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { App } from "./App";

describe("application shell", () => {
  it("shows the grade archive name", () => {
    render(<App />);

    expect(screen.getByRole("heading", { name: "成绩档案" })).toBeInTheDocument();
  });
});
