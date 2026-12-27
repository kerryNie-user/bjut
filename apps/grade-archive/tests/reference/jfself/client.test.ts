// @vitest-environment node
import { describe, expect, it } from "vitest";

import { networkBillingSchema } from "../../../src/domain/campus.js";
import { AuthenticationError, ParserChangedError } from "../../../src/domain/errors.js";
import { JfselfClient } from "./client.js";
import { parseDashboard, parseLogin, parseReservation } from "./parser.js";

const loginPage = `<form class="v-form" action="/Self/login/verify;jsessionid=initial" method="post">
  <input type="hidden" name="checkcode" value="3141">
  <input name="account"><input type="password" name="password">
  <div id="randomDiv" class="form-group hide"><input id="code" name="code"></div></form>`;
const dashboard = `<dl><dt>12 <small>MB</small></dt><dd>已用流量</dd></dl>
  <dl><dt>134 <small>MB</small></dt><dd>可用流量</dd></dl>
  <dl><dt>0.1234 <small> 元</small></dt><dd>账户余额</dd></dl>
  <div class="row"><div><label>账　　号：</label></div><div><span>student</span></div></div>
  <div class="row"><div><label>套　　餐：</label></div><div><span>
    当前校园套餐 <small>每月20元购买100GB流量，超出后按量计费。</small>
  </span></div></div>
  <div class="row"><label>计费周期：</label><div><span>
    <span>2025-12-01</span> 至 <span>2025-12-31</span>
  </span></div></div>`;
const choices = `<h2>预约套餐</h2><span class="pick-card-title">套餐：未选择套餐</span>`;
const reserved = choices + `<div class="alert alert-info"><strong>当前已预约套餐：</strong>
  <div>您已预约 2026-01-01 使用新套餐：下月校园套餐 - 每月免费赠送20GB流量，超出按量计费；</div>
  <a href="/Self/service/change">取消预约套餐</a></div>`;
const credentials = { username: "student", password: "test+&only" };

function simulate(options: { login?: string; target?: string; redirect?: number; packages?: string } = {}) {
  const calls: { path: string; method: string; init: RequestInit }[] = [];
  const transport: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    calls.push({ path: url.pathname, method: init.method ?? "GET", init });
    if (url.origin !== "https://jfself.bjut.edu.cn") return new Response("", { status: 400 });
    switch (url.pathname) {
      case "/Self/login/":
        return new Response(options.login ?? loginPage, { headers: { "set-cookie": "JSESSIONID=initial; Path=/Self/" } });
      case "/Self/login/randomCode":
        return new Response("image");
      case "/Self/login/verify;jsessionid=initial":
        return new Response(null, { status: options.redirect ?? 302, headers: {
          location: options.target ?? "/Self/dashboard", "set-cookie": "JSESSIONID=final; Path=/Self/",
        } });
      case "/Self/dashboard":
        return new Response(dashboard);
      case "/Self/service/package":
        return new Response(options.packages ?? reserved);
      default:
        return new Response("", { status: 400 });
    }
  };
  return { client: new JfselfClient(transport), calls };
}

describe("JFSELF 只读查询", () => {
  it("仅提交一次官方登录表单，按新会话读取余额、当期套餐与跨年预约", async () => {
    const { client, calls } = simulate();
    const data = networkBillingSchema.parse(await client.fetch(credentials));
    expect(calls.map(c => [c.method, c.path])).toEqual([
      ["GET", "/Self/login/"], ["GET", "/Self/login/randomCode"], ["POST", "/Self/login/verify;jsessionid=initial"],
      ["GET", "/Self/dashboard"], ["GET", "/Self/service/package"],
    ]);
    const fields = new URLSearchParams(String(calls[2]?.init.body));
    expect(Object.fromEntries(fields)).toEqual({ account: "student", password: credentials.password, checkcode: "3141", code: "" });
    expect(calls.every(c => c.init.redirect === "manual")).toBe(true);
    expect(calls.every(c => new Headers(c.init.headers).get("accept-language")?.startsWith("zh-CN"))).toBe(true);
    expect(new Headers(calls[2]?.init.headers).get("cookie")).toBe("JSESSIONID=initial");
    expect(new Headers(calls[3]?.init.headers).get("cookie")).toBe("JSESSIONID=final");
    expect(calls[3]?.init.body).toBeUndefined();
    expect(data).toMatchObject({ source: "jfself", balance: 0.1234, subscriptions: [
      { name: "当前校园套餐", price: "20 元/月", status: "生效中", period: "2025-12-01 至 2025-12-31",
        usage: "已用 12 MB · 可用 134 MB", description: "每月20元购买100GB流量，超出后按量计费。" },
      { name: "下月校园套餐", price: "免费", status: "已预约", period: "2026-01-01 起生效" },
    ] });
    expect(JSON.stringify(data)).not.toContain("student");
  });

  it("可选套餐不计入订阅，页面结构异常不声称没有预约", async () => {
    expect(parseReservation(choices)).toBeNull();
    expect(() => parseReservation("<p>请稍后</p>")).toThrow(ParserChangedError);
    const partial = await simulate({ packages: "<p>维护中</p>" }).client.fetch(credentials);
    expect(partial.balance).toBe(0.1234);
    expect(partial.subscriptions).toHaveLength(1);
    expect(partial.notice).toContain("暂时无法读取预约套餐");
  });

  it("保留零余额和欠费，缺失余额不填零，特殊流量值不视为负用量", () => {
    const parse = (money: string) => parseDashboard(dashboard.replace("0.1234", money), "student");
    expect(parse("0.00").balance).toBe(0);
    expect(parse("-2.317").balance).toBe(-2.317);
    expect(parse("--").balance).toBeNull();
    expect(parseDashboard(dashboard.replace("134", "-1"), "student").subscriptions?.[0]?.usage).toBe("已用 12 MB");
    expect(parseDashboard(dashboard.replace("当前校园套餐", "--"), "student").subscriptions).toBeNull();
  });

  it("拒绝与当前账号不符的页面", () => {
    expect(() => parseDashboard(dashboard, "someone-else")).toThrow(ParserChangedError);
  });

  it("没有识别到套餐时仍可独立读取流量，缺失字段不会显示为零", () => {
    const html = dashboard.replace("当前校园套餐", "--");
    expect(parseDashboard(html, "student").traffic).toEqual({ used: "12 MB", available: "134 MB" });
    expect(parseDashboard(html.replace("134", "-1"), "student").traffic).toEqual({ used: "12 MB" });
    expect(parseDashboard(html.replace("134", "0"), "student").traffic?.available).toBe("0 MB");
  });

  it("验证码可见时不提交密码，表单路径变更时同样停止", async () => {
    const { client, calls } = simulate({ login: loginPage.replace("form-group hide", "form-group") });
    await expect(client.fetch(credentials)).rejects.toThrow(/验证码/);
    expect(calls).toHaveLength(1);
    expect(() => parseLogin(loginPage.replace("/Self/login/verify", "https://other.invalid/"))).toThrow(ParserChangedError);
  });

  it("登录失败后停止，不在错误内回显网页内容", async () => {
    const { client, calls } = simulate({ target: "/Self/login/" });
    await expect(client.fetch(credentials)).rejects.toThrow(AuthenticationError);
    expect(calls.filter(c => c.method === "POST")).toHaveLength(1);
    expect(calls.at(-1)?.path).toBe("/Self/login/");
  });

  it.each([
    [302, "https://example.org/Self/dashboard"],
    [302, "/Self/service/change"],
    [307, "/Self/dashboard"],
    [307, "/Self/login/verify;jsessionid=initial"],
  ] as const)("不向其他目的地发送登录表单或执行非查询操作 %i %s", async (redirect, target) => {
    const { client, calls } = simulate({ target, redirect });
    await expect(client.fetch(credentials)).rejects.toMatchObject({ code: "CAMPUS_UNAVAILABLE" });
    expect(calls).toHaveLength(3);
  });
});
