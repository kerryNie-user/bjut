import assert from "node:assert/strict";
import { test } from "node:test";

import { openNetworkBrowser, startWebServer } from "../src/web-server.mjs";

test("opens the Windows browser with the loopback URL passed as data", async () => {
  const calls = [];
  await openNetworkBrowser("http://127.0.0.1:17321", {
    platform: "win32",
    run: async (...args) => { calls.push(args); return { code: 0 }; },
  });
  assert.equal(calls[0][0], "powershell.exe");
  assert.equal(calls[0][2], "http://127.0.0.1:17321/");
  await assert.rejects(openNetworkBrowser("https://example.com"), /本地/);
});

test("closes the listening server when opening the browser fails", async () => {
  await assert.rejects(startWebServer({
    port: 0,
    html: "test",
    openImpl: async () => { throw new Error("browser unavailable"); },
  }), /browser unavailable/);
});

async function harness() {
  const calls = [];
  const service = {
    status: async () => ({ configured: false, state: "captive", environment: "dorm" }),
    saveCredentials: async (value) => { calls.push({ type: "credentials", value }); return { configured: true }; },
    login: async () => { calls.push({ type: "login" }); return { success: true, message: "认证成功。" }; },
  };
  const app = await startWebServer({
    service,
    html: "<!doctype html><meta name=token content=\"__BJUT_TOKEN__\"><h1>网络登录</h1>",
    token: "test-token",
    port: 0,
    openBrowser: false,
  });
  return { app, calls };
}

async function request(app, path, { method = "GET", token, body, headers = {} } = {}) {
  return fetch(`${app.url}${path}`, {
    method,
    headers: {
      ...(token ? { "x-bjut-token": token } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body,
  });
}

test("serves the UI only on a loopback URL with a per-process token", async (t) => {
  const { app } = await harness();
  t.after(() => app.close());
  assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const response = await request(app, "/");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /content="test-token"/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.match(response.headers.get("content-security-policy"), /connect-src 'self'/);
});

test("protects status and mutation APIs with the startup token", async (t) => {
  const { app, calls } = await harness();
  t.after(() => app.close());

  assert.equal((await request(app, "/api/status")).status, 403);
  const statusResponse = await request(app, "/api/status", { token: "test-token" });
  assert.equal(statusResponse.status, 200);
  assert.deepEqual(await statusResponse.json(), {
    configured: false,
    state: "captive",
    environment: "dorm",
  });

  const credentialsResponse = await request(app, "/api/credentials", {
    method: "POST",
    token: "test-token",
    body: JSON.stringify({ username: "student", password: "secret" }),
  });
  assert.equal(credentialsResponse.status, 200);
  assert.deepEqual(await credentialsResponse.json(), { configured: true });
  assert.deepEqual(calls[0], {
    type: "credentials",
    value: { username: "student", password: "secret" },
  });

  const loginResponse = await request(app, "/api/login", {
    method: "POST",
    token: "test-token",
    body: "{}",
  });
  assert.equal(loginResponse.status, 200);
  assert.equal((await loginResponse.json()).success, true);
});

test("rejects malformed JSON, oversized bodies, and unknown routes", async (t) => {
  const { app } = await harness();
  t.after(() => app.close());

  const malformed = await request(app, "/api/credentials", {
    method: "POST",
    token: "test-token",
    body: "{",
  });
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "请求格式无效。" });

  const oversized = await request(app, "/api/credentials", {
    method: "POST",
    token: "test-token",
    body: JSON.stringify({ username: "x".repeat(9000), password: "secret" }),
  });
  assert.equal(oversized.status, 413);

  assert.equal((await request(app, "/missing")).status, 404);
});

test("does not enable cross-origin access", async (t) => {
  const { app } = await harness();
  t.after(() => app.close());
  const response = await request(app, "/api/status", {
    token: "test-token",
    headers: { origin: "https://attacker.invalid" },
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("access-control-allow-origin"), null);
});
