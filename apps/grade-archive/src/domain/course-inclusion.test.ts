import { describe, expect, it } from "vitest";

import { inclusionStatusForCategory, isInclusionEditable } from "./course-inclusion.js";

describe("course inclusion category rules", () => {
  it.each([
    "公共基础必修课",
    "学科基础必修课",
    "实践环节必修课",
    "专业选修课",
  ])("includes %s", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("included");
    expect(isInclusionEditable(category)).toBe(false);
  });

  it.each(["通识教育选修课", "校选修课", "自主课程"])("excludes %s", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("excluded");
    expect(isInclusionEditable(category)).toBe(false);
  });

  it.each([null, "", "新课程类别"])("leaves %s pending and editable", (category) => {
    expect(inclusionStatusForCategory(category)).toBe("pending");
    expect(isInclusionEditable(category)).toBe(true);
  });

  it("uses exact category names", () => {
    expect(inclusionStatusForCategory("公共基础必修课（旧）")).toBe("pending");
  });
});
