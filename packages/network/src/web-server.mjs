import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";

import { LoginService } from "./login-service.mjs";
import { runProcess } from "./credentials.mjs";

export async function openNetworkBrowser(url, { platform = process.platform, run = runProcess } = {}) {
  const target = new URL(url);
  if (target.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(target.hostname)) {
    throw new Error("只能打开本地网络页面");
  }
  const result = platform === "win32"
    ? await run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "Start-Process -FilePath ([Console]::In.ReadToEnd())"], target.href)
    : await run("/usr/bin/open", [target.href]);
  if (result.code !== 0) throw new Error("无法打开网络页面");
}

const MAX_BODY_BYTES = 8 * 1024;
const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'none'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

function send(response, status, body, contentType = "application/json; charset=utf-8") {
  response.writeHead(status, { ...SECURITY_HEADERS, "content-type": contentType });
  response.end(typeof body === "string" ? body : JSON.stringify(body));
}

async function readJson(request) {
  let size = 0;
  let oversized = false;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      oversized = true;
    } else {
      chunks.push(chunk);
    }
  }
  if (oversized) {
    const error = new Error("oversized");
    error.code = "BODY_TOO_LARGE";
    throw error;
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    const error = new Error("invalid json");
    error.code = "INVALID_JSON";
    throw error;
  }
}

function validHost(value) {
  return /^(127\.0\.0\.1|localhost):\d+$/.test(String(value || ""));
}

export async function startWebServer({
  service = new LoginService(),
  html,
  token = randomBytes(24).toString("base64url"),
  host = "127.0.0.1",
  port = 17321,
  openBrowser = true,
  openImpl = openNetworkBrowser,
} = {}) {
  const template = html ?? await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  let appUrl = "";

  const server = createServer(async (request, response) => {
    const requestUrl = new URL(request.url || "/", appUrl || `http://${host}`);
    if (!validHost(request.headers.host)) {
      send(response, 403, { error: "请求被拒绝。" });
      return;
    }

    if (requestUrl.pathname === "/" && request.method === "GET") {
      send(
        response,
        200,
        template.replaceAll("__BJUT_TOKEN__", token),
        "text/html; charset=utf-8",
      );
      return;
    }
    if (!requestUrl.pathname.startsWith("/api/")) {
      send(response, 404, { error: "未找到。" });
      return;
    }

    const origin = request.headers.origin;
    if (request.headers["x-bjut-token"] !== token || (origin && origin !== appUrl)) {
      send(response, 403, { error: "请求被拒绝。" });
      return;
    }

    try {
      if (requestUrl.pathname === "/api/status" && request.method === "GET") {
        send(response, 200, await service.status());
        return;
      }
      if (requestUrl.pathname === "/api/credentials" && request.method === "POST") {
        if (!String(request.headers["content-type"] || "").startsWith("application/json")) {
          send(response, 415, { error: "请求格式无效。" });
          return;
        }
        send(response, 200, await service.saveCredentials(await readJson(request)));
        return;
      }
      if (requestUrl.pathname === "/api/login" && request.method === "POST") {
        await readJson(request);
        send(response, 200, await service.login());
        return;
      }
      send(response, 404, { error: "未找到。" });
    } catch (error) {
      if (error.code === "BODY_TOO_LARGE") {
        send(response, 413, { error: "请求内容过大。" });
      } else if (error.code === "INVALID_JSON" || /账号和密码不能为空/.test(error.message)) {
        send(response, 400, { error: "请求格式无效。" });
      } else {
        send(response, 500, { error: "操作失败，请稍后重试。" });
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  appUrl = `http://${host}:${address.port}`;
  if (openBrowser) {
    try { await openImpl(appUrl); }
    catch (error) {
      await new Promise((resolve) => server.close(resolve));
      throw error;
    }
  }

  return {
    url: appUrl,
    token,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
