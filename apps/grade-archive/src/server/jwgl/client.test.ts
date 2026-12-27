// @vitest-environment node
import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it, vi } from "vitest";

import { encryptPassword, ZhengfangClient } from "./client.js";

function loginFixture({ mode, locked = false, restriction = "0_null", result = "<main>authenticated</main>", baseUrl = "https://jwglxt.bjut.edu.cn/", action = "login_slogin.html", extra = "" }: {
  mode?: string | undefined; locked?: boolean; restriction?: unknown; result?: string; baseUrl?: string; action?: string; extra?: string;
} = {}) {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
  const key = publicKey.export({ format: "jwk" });
  const html = `${mode === undefined ? '' : `<input id="mmsfjm" value="${mode}">`}${locked ? '<input id="mmsrddcshkzfs" value="1"><input id="yzcskz" value="5"><input id="dlsbsdsj" value="10">' : ''}
    <form action="${action}" method="post"><input type="hidden" name="csrftoken" value="fixture-token"><input name="yhm"><input type="hidden" id="hidMm" name="mm"><input type="password" id="mm" name="mm">${extra}</form>`;
  const close = vi.fn(async () => {});
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === "/xtgl/login_getPublicKey.html") return Response.json({ modulus: key.n, exponent: key.e });
    if (path === "/xtgl/login_cxDlxgxx.html") return Response.json(restriction);
    if (path === "/xtgl/login_slogin.html") return new Response(init?.method === "POST" ? result : html);
    throw new Error("Unexpected fixture request");
  });
  const operation = vi.fn(async () => "done");
  const credentials = { baseUrl, username: "fixture-account", password: "fixture-secret" };
  const client = new ZhengfangClient(async () => ({ request, close }));
  return { request, close, privateKey, operation, run: () => client.withSession(credentials, operation) };
}

describe("official login configuration", () => {
  const timeout = new TypeError("fetch failed", { cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });

  it("retries an initial login page timeout once before submitting credentials", async () => {
    const h = loginFixture({ mode: "0" });
    h.request.mockRejectedValueOnce(timeout);
    await expect(h.run()).resolves.toBe("done");
    expect(h.request.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "GET", "POST"]);
    const offline = loginFixture({ mode: "0" });
    offline.request.mockRejectedValue(timeout);
    await expect(offline.run()).rejects.toMatchObject({ code: "REMOTE_REQUEST_FAILED" });
    expect(offline.request).toHaveBeenCalledTimes(2);
  });

  it("never repeats a timed out password submission", async () => {
    const h = loginFixture({ mode: "0" });
    h.request.mockResolvedValueOnce(new Response(
      '<input id="mmsfjm" value="0"><form action="login_slogin.html"><input name="yhm"><input type="password" name="mm"></form>',
    )).mockRejectedValueOnce(timeout);
    await expect(h.run()).rejects.toMatchObject({ code: "REMOTE_REQUEST_FAILED" });
    expect(h.request.mock.calls.map(([, init]) => init?.method)).toEqual(["GET", "POST"]);
  });

  it.each(["0", "1", undefined])("follows mmsfjm=%s and submits both password fields", async mode => {
    const h = loginFixture({ mode });
    await expect(h.run()).resolves.toBe("done");
    const keyRequests = h.request.mock.calls.filter(([url]) => new URL(url).pathname.includes("getPublicKey"));
    expect(keyRequests).toHaveLength(mode === "0" ? 0 : 1);
    const login = h.request.mock.calls.find(([url, init]) => new URL(url).pathname === "/xtgl/login_slogin.html" && init?.method === "POST");
    const body = new URLSearchParams(String(login?.[1]?.body));
    expect(body.get("yhm")).toBe("fixture-account");
    const passwords = body.getAll("mm");
    expect(passwords).toHaveLength(2);
    expect(passwords[0]).toBe(passwords[1]);
    if (mode === "0") expect(passwords).toEqual(["fixture-secret", "fixture-secret"]);
    else expect(privateDecrypt({ key: h.privateKey, padding: constants.RSA_PKCS1_PADDING }, Buffer.from(passwords[0]!, "base64")).toString()).toBe("fixture-secret");
    expect(h.close).toHaveBeenCalledOnce();
  });

  it.each([
    { baseUrl: "http://jwglxt.bjut.edu.cn/" },
    { baseUrl: "https://other.invalid/" },
    { action: "https://other.invalid/xtgl/login_slogin.html" },
  ])("rejects raw password submission outside the same HTTPS official origin: %j", async options => {
    const h = loginFixture({ mode: "0", ...options });
    await expect(h.run()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
    expect(h.request.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(h.close).toHaveBeenCalledOnce();
  });

  it("stops during the official lock interval before requesting a key or submitting passwords", async () => {
    const h = loginFixture({ mode: "1", locked: true, restriction: `20_${Date.now()}` });
    await expect(h.run()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED", message: expect.stringContaining("暂时锁定") });
    expect(h.request.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/xtgl/login_slogin.html", "/xtgl/login_cxDlxgxx.html"]);
    const body = new URLSearchParams(String(h.request.mock.calls[1]?.[1]?.body));
    expect([...body.keys()]).toEqual(["yhm"]);
    expect(h.operation).not.toHaveBeenCalled();
    expect(h.close).toHaveBeenCalledOnce();
  });

  it.each(["0_null", "0_", "4_null", `20_${Date.now() - 11 * 60_000}`])("allows an unlocked official state without resetting its counter: %s", async restriction => {
    const h = loginFixture({ mode: "0", locked: true, restriction });
    await expect(h.run()).resolves.toBe("done");
    expect(h.request.mock.calls.some(([url]) => url.includes("cxUpdateDlsbcs"))).toBe(false);
  });

  it.each([null, {}, "not-a-counter", "20_null"])("does not submit passwords when enabled restriction data cannot be interpreted: %j", async restriction => {
    const h = loginFixture({ mode: "0", locked: true, restriction });
    await expect(h.run()).rejects.toMatchObject({ code: "PARSER_CHANGED" });
    expect(h.request.mock.calls.filter(([url, init]) => new URL(url).pathname === "/xtgl/login_slogin.html" && init?.method === "POST")).toHaveLength(0);
  });

  it("reports a missing official account without trying a password", async () => {
    const h = loginFixture({ mode: "0", locked: true, restriction: "0" });
    await expect(h.run()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED", message: expect.stringContaining("未找到该账号") });
    expect(h.request).toHaveBeenCalledTimes(2);
  });

  it("does not submit a password if the current form explicitly requires a visible captcha", async () => {
    const h = loginFixture({ mode: "0", extra: '<input name="yzm" required>' });
    await expect(h.run()).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED", message: expect.stringContaining("验证码") });
    expect(h.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["用户名或密码不正确", "明确拒绝"],
    ["验证码错误", "验证码"],
    ["账号已被锁定", "暂时锁定"],
    ["令牌已过期", "未建立登录会话"],
  ])("classifies actual server outcomes without exposing response text: %s", async (hint, expected) => {
    const result = `<form><input name="yhm"><input name="mm" type="password"></form><p id="tips">${hint} fixture-account fixture-secret</p>`;
    const h = loginFixture({ mode: "0", result });
    const pending = h.run();
    await expect(pending).rejects.toMatchObject({ code: "AUTHENTICATION_FAILED", message: expect.stringContaining(expected) });
    try { await pending; } catch (error) { expect((error as Error).message).not.toMatch(/fixture-account|fixture-secret/); }
  });
});

describe("Zhengfang password encryption", () => {
  it("uses RSA PKCS#1 v1.5 with the supplied public key", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const jwk = publicKey.export({ format: "jwk" });
    if (jwk.n === undefined || jwk.e === undefined) throw new Error("RSA JWK 缺少 n/e");

    const encrypted = encryptPassword("secret", { modulus: jwk.n, exponent: jwk.e });
    const decrypted = privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      Buffer.from(encrypted, "base64"),
    );

    expect(decrypted.toString("utf8")).toBe("secret");
  });
});

describe("Zhengfang session", () => {
  it("keeps redirect cookies and verifies grades by term", async () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const key = publicKey.export({ format: "jwk" });
    if (key.n === undefined || key.e === undefined) throw new Error("RSA JWK 缺少 n/e");
    const gradeQueries: URLSearchParams[] = [];
    let omitSecondTerm = false;
    const termOne = { jxb_id: "41", xnm: "2024", xqm: "3", kch: "CS101", kcmc: "程序设计", cj: "95", xf: "3", kcxzmc: "学科基础必修课" };
    const termTwo = { jxb_id: "42", xnm: "2024", xqm: "12", kch: "CS102", kcmc: "数据结构", cj: "90", xf: "3", kcxzmc: "新课程类别" };

    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/xtgl/login_slogin.html" && request.method === "GET") {
        if (request.headers.cookie?.includes("AUTH=ready")) {
          response.writeHead(302, { location: "/xtgl/index_initMenu.html" }).end();
          return;
        }
        response.setHeader("set-cookie", "JSESSIONID=initial; Path=/; HttpOnly");
        response.end('<form action="/xtgl/login_slogin.html" method="post"><input type="hidden" name="csrftoken" value="token"><input name="yhm"><input type="password" name="mm"></form>');
        return;
      }
      if (url.pathname === "/xtgl/login_getPublicKey.html") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ modulus: key.n, exponent: key.e }));
        return;
      }
      if (url.pathname === "/xtgl/login_slogin.html" && request.method === "POST") {
        response.writeHead(302, {
          location: "/xtgl/login_slogin.html",
          "set-cookie": "AUTH=ready; Path=/; HttpOnly",
        }).end();
        return;
      }
      if (url.pathname === "/xtgl/index_initMenu.html") {
        response.end("<main>authenticated</main>");
        return;
      }
      if (url.pathname === "/cjcx/cjcx_cxDgXscj.html" && request.headers.cookie?.includes("AUTH=ready")) {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const query = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        gradeQueries.push(query);
        const term = `${query.get("xnm") ?? ""}:${query.get("xqm") ?? ""}`;
        const items = term === ":"
          ? [termOne, termTwo]
          : term === "2024:3"
            ? [termOne]
            : omitSecondTerm ? [] : [termTwo];
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ items }));
        return;
      }
      response.writeHead(401).end("unauthorized");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const address = server.address() as AddressInfo;
      let closedTransports = 0;
      const client = new ZhengfangClient(async () => ({
        request: (url, init) => fetch(url, init),
        close: async () => { closedTransports += 1; },
      }));
      const credentials = {
        baseUrl: `http://127.0.0.1:${address.port}/`,
        username: "student",
        password: "secret",
      };
      const { courses: grades, rankings } = await client.fetchGrades(credentials);
      expect(rankings).toEqual({ preview: null, result: null });
      expect(grades).toHaveLength(2);
      expect(grades).toMatchObject([
        { category: "学科基础必修课", inclusionStatus: "included", inclusionSource: "rule" },
        { category: "新课程类别", inclusionStatus: "pending", inclusionSource: "rule" },
      ]);
      expect(gradeQueries.map((query) => [query.get("xnm"), query.get("xqm")])).toEqual([
        ["", ""],
        ["2024", "3"],
        ["2024", "12"],
      ]);
      omitSecondTerm = true;
      await expect(client.fetchGrades(credentials)).rejects.toMatchObject({
        code: "PARSER_CHANGED",
        message: "逐学期成绩与汇总查询不一致",
      });
      expect(closedTransports).toBe(2);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve(undefined)));
    }
  });
});
