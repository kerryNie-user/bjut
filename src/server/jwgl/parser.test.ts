import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ParserChangedError } from "../../domain/errors.js";
import { parseGradePayload, parseLoginForm } from "./parser.js";

function fixture(name: string): string {
  return readFileSync(`tests/fixtures/${name}`, "utf8");
}

describe("Zhengfang parser", () => {
  it("discovers the login form and hidden token", () => {
    expect(parseLoginForm(fixture("jwgl-login.html"), "https://jwglxt.bjut.edu.cn/")).toEqual({
      action: "https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html",
      usernameField: "yhm",
      passwordField: "mm",
      hiddenFields: { csrftoken: "fixture-token", language: "zh_CN" },
    });
  });

  it("converts the grade payload into typed external records", () => {
    const payload: unknown = JSON.parse(fixture("jwgl-grades.json"));

    expect(parseGradePayload(payload)).toEqual([
      {
        externalId: "20250142",
        yearCode: "2025",
        semesterCode: "3",
        courseCode: "CS301",
        name: "操作系统",
        termCode: "2025-2026-1",
        termName: "2025-2026-1",
        scoreNumeric: 90,
        scoreText: "90",
        credits: 3,
        category: "专业必修",
      },
    ]);
  });

  it("accepts a term with no published grades", () => {
    expect(parseGradePayload({ items: [] })).toEqual([]);
  });

  it("throws PARSER_CHANGED when required external fields disappear", () => {
    expect(() => parseGradePayload({ items: [{ kcmc: "操作系统" }] })).toThrowError(
      ParserChangedError,
    );
  });
});
