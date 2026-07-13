import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SemesterTimeline } from "./SemesterTimeline";

const items = [
  { termCode: "2025-2026-2", termName: "2025-2026-2", courseCount: 10 },
  { termCode: "2025-2026-1", termName: "2025-2026-1", courseCount: 17 },
];

describe("SemesterTimeline", () => {
  afterEach(cleanup);

  it("renders the selected term and emits a new selection", () => {
    const onSelect = vi.fn();
    render(<SemesterTimeline items={items} selectedTermCode="2025-2026-2" disabled={false} onSelect={onSelect} />);

    expect(screen.queryByText("全部学期")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "2025–2026 春季，10 门课程" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "2025–2026 秋季，17 门课程" }));
    expect(onSelect).toHaveBeenCalledWith("2025-2026-1");
  });

  it("disables every term while synchronization is running", () => {
    render(<SemesterTimeline items={items} selectedTermCode="2025-2026-2" disabled onSelect={vi.fn()} />);
    for (const button of screen.getAllByRole("button")) expect(button).toBeDisabled();
  });
});
