import { describe, expect, it } from "vitest";

import { describeSemester, sortTermCodesNewestFirst } from "./semester.js";

describe("semester display", () => {
  it("describes standard autumn and spring terms", () => {
    expect(describeSemester("2025-2026-1", "2025-2026-1")).toEqual({
      academicYear: "2025–2026",
      season: "秋季",
    });
    expect(describeSemester("2025-2026-2", "2025-2026-2")).toEqual({
      academicYear: "2025–2026",
      season: "春季",
    });
  });

  it("falls back to the original term name for unknown codes", () => {
    expect(describeSemester("summer-2026", "2026 暑期")).toEqual({
      academicYear: "2026 暑期",
      season: null,
    });
  });

  it("rejects a malformed academic-year range as an unknown code", () => {
    expect(describeSemester("2025-2027-1", "特殊学期")).toEqual({
      academicYear: "特殊学期",
      season: null,
    });
  });

  it("sorts term codes newest first", () => {
    expect(sortTermCodesNewestFirst([
      "2024-2025-2",
      "2025-2026-1",
      "2024-2025-1",
      "2025-2026-2",
    ])).toEqual([
      "2025-2026-2",
      "2025-2026-1",
      "2024-2025-2",
      "2024-2025-1",
    ]);
  });
});
