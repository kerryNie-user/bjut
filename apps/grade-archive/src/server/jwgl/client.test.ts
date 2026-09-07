// @vitest-environment node
import { constants, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { describe, expect, it } from "vitest";

import { encryptPassword, ZhengfangClient } from "./client.js";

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
      const grades = await client.fetchGrades(credentials);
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
