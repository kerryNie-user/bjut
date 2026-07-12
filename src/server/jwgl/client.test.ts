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
  it("keeps cookies issued by login redirects", async () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const key = publicKey.export({ format: "jwk" });
    if (key.n === undefined || key.e === undefined) throw new Error("RSA JWK 缺少 n/e");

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
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({
          items: [{ jxb_id: "42", xnm: "2025", xqm: "3", kch: "CS301", kcmc: "操作系统", cj: "90", xf: "3" }],
        }));
        return;
      }
      response.writeHead(401).end("unauthorized");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    try {
      const address = server.address() as AddressInfo;
      const grades = await new ZhengfangClient().fetchGrades({
        baseUrl: `http://127.0.0.1:${address.port}/`,
        username: "student",
        password: "secret",
      });
      expect(grades).toHaveLength(1);
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve(undefined)));
    }
  });
});
