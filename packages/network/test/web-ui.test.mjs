import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("ships a self-contained Keychain-backed login interface", async () => {
  const html = await readFile(new URL("../web/index.html", import.meta.url), "utf8");
  assert.match(html, /<title>北工大网络登录<\/title>/);
  assert.match(html, /id="credential-form"/);
  assert.match(html, /id="username"/);
  assert.match(html, /id="password"/);
  assert.match(html, /id="save-credentials"/);
  assert.match(html, /id="edit-credentials"/);
  assert.match(html, /id="login-network"/);
  assert.match(html, /id="status"[^>]+aria-live="polite"/);
  assert.match(html, /__BJUT_TOKEN__/);
  assert.match(html, /apiRequest\("\/api\/status"/);
  assert.match(html, /apiRequest\("\/api\/credentials"/);
  assert.match(html, /apiRequest\("\/api\/login"/);
  assert.match(html, /elements\.password\.value = ""/);
  assert.match(html, /elements\.username\.value = ""/);
  assert.doesNotMatch(html, /localStorage|sessionStorage|indexedDB|document\.cookie/i);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href=/i);
  assert.doesNotMatch(html, /innerHTML/);
});
