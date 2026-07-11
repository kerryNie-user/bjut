import { describe, expect, it } from "vitest";

import { ImportRowError } from "../../domain/errors.js";
import { parseTabularRows } from "./tabular-import.js";

describe("parseTabularRows", () => {
  it("converts named columns into typed pending courses", () => {
    const courses = parseTabularRows(
      [{ 学期: "2025-2026-1", 课程: "操作系统", 成绩: 90, 学分: 3 }],
      "csv",
    );

    expect(courses).toMatchObject([
      {
        termCode: "2025-2026-1",
        termName: "2025-2026-1",
        name: "操作系统",
        scoreNumeric: 90,
        scoreText: "90",
        credits: 3,
        inclusionStatus: "pending",
        source: "csv",
      },
    ]);
  });

  it("reports the spreadsheet row when a required value is missing", () => {
    expect(() =>
      parseTabularRows([{ 学期: "2025-2026-1", 课程: "操作系统", 成绩: 90 }], "excel"),
    ).toThrowError(expect.objectContaining<Partial<ImportRowError>>({
      code: "IMPORT_ROW_ERROR",
      rowNumber: 2,
    }));
  });
});
