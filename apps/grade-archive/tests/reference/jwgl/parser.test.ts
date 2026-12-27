import { describe, expect, it } from "vitest";

import { ParserChangedError } from "../../../src/domain/errors.js";
import { loginFailureMessage, pageContainsLoginForm, parseGradePayload, parseLoginForm } from "./parser.js";

const loginHtml = `
  <form action="/xtgl/login_slogin.html" method="post">
    <input type="hidden" name="csrftoken" value="fixture-token" />
    <input type="hidden" name="language" value="zh_CN" />
    <input name="yhm" />
    <input type="password" name="mm" />
  </form>
`;

describe("Zhengfang parser", () => {
  it("discovers the login form and hidden token", () => {
    expect(parseLoginForm(loginHtml, "https://jwglxt.bjut.edu.cn/")).toEqual({
      action: "https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html",
      usernameField: "yhm",
      passwordField: "mm",
      hiddenFields: { csrftoken: "fixture-token", language: "zh_CN" },
      passwordEncryption: "rsa",
      passwordFieldCount: 1,
      captchaRequired: false,
    });
  });

  it("reads global encryption and lock settings outside the form and preserves duplicate password fields", () => {
    const html = '<input id="mmsfjm" value="0"><input id="mmsrddcshkzfs" value="1"><input id="yzcskz" value="5"><input id="dlsbsdsj" value="10">'
      + loginHtml.replace('<input type="password"', '<input type="hidden" name="mm" value=""><input type="password"');
    expect(parseLoginForm(html, "https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html")).toMatchObject({
      passwordEncryption: "plain", passwordFieldCount: 2, lockPolicy: { threshold: 5, minutes: 10 }, captchaRequired: false,
    });
  });

  it("resolves a relative action against the actual login page", () => {
    const html = loginHtml.replace('/xtgl/login_slogin.html', 'login_slogin.html');
    expect(parseLoginForm(html, "https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html").action)
      .toBe("https://jwglxt.bjut.edu.cn/xtgl/login_slogin.html");
  });

  it.each([
    ['<input name="yzm" required>', true],
    ['<input name="yzm">', false],
    ['<input name="yzm" required disabled>', false],
    ['<div style="display:none"><input name="yzm" required></div>', false],
    ['<input name="yzm" type="hidden" required>', false],
  ])("only treats an explicitly required visible captcha as blocking: %s", (input, required) => {
    const html = loginHtml.replace('</form>', `${input}</form>`);
    expect(parseLoginForm(html, "https://jwglxt.bjut.edu.cn/").captchaRequired).toBe(required);
  });

  it.each([
    ["用户名或密码不正确，请重新输入！", "明确拒绝了账号或密码"],
    ["验证码错误", "验证码"],
    ["密码错误次数过多，账号已锁定", "暂时锁定"],
    ["", "未建立登录会话"],
    ["表单令牌已过期", "未建立登录会话"],
  ])("classifies login failures without inventing a password rejection: %s", (hint, expected) => {
    const html = `${loginHtml}<div id="tips">${hint}</div>`;
    expect(loginFailureMessage(html)).toContain(expected);
    expect(loginFailureMessage(html.replace(hint, `${hint} fixture-account fixture-secret`))).not.toMatch(/fixture-account|fixture-secret/);
  });

  it("does not combine fields from unrelated forms into a failed login", () => {
    const html = '<main>已登录</main><form><input name="yhm"></form><form><input type="password" name="mm"></form>';
    expect(pageContainsLoginForm(html)).toBe(false);
    expect(loginFailureMessage(html)).toBeNull();
  });

  it("converts the grade payload into typed external records", () => {
    expect(parseGradePayload({ items: [{
      jxb_id: "20250142",
      xnm: "2025",
      xqm: "3",
      kch: "CS301",
      kcmc: "操作系统",
      cj: "90",
      xf: "3",
      kcxzmc: "专业必修",
    }] })).toEqual([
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
