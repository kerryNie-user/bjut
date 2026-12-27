import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { domainScript, validatePayload } from "./macos/native-runtime.mjs";

test("首次安装只配置本机域名和反向代理，不添加免密规则", () => {
  const script = domainScript();
  assert.match(script, /domain='bjut.com'/);
  assert.match(script, /launchctl bootstrap system/);
  assert.doesNotMatch(script, /sudoers|visudo|NOPASSWD/);
  const payloads = [...script.matchAll(/'%s' '([a-z0-9+/=]+)'/gi)].map(([, body]) =>
    Buffer.from(body, "base64").toString(),
  );
  const config = payloads.find((p) => p.includes("ProxyPassReverse"));
  assert.match(config, /Listen 127\.0\.0\.1:80/);
  assert.match(config, /User _www\nGroup _www/);
  assert.match(config, /ProxyPass \/ http:\/\/127\.0\.0\.1:4319/);
});
test("应用程序包拒绝个人数据、开发产物和旧版 Node 运行时", (context) => {
  const root = mkdtempSync(join(tmpdir(), "bjut-filter-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "index.js"), "");
  validatePayload(root);
  for (const file of [
    "node",
    "node_modules",
    "credentials.json",
    ".env.local",
    "grades.sqlite-wal",
    "server.log",
    "dist-server",
    "path.map",
    "old.mjs",
  ]) {
    writeFileSync(join(root, file), "");
    assert.throws(() => validatePayload(root), /不应打包/);
    rmSync(join(root, file));
  }
  if (process.platform !== "win32") {
    symlinkSync(join(root, "index.js"), join(root, "link"));
    assert.throws(() => validatePayload(root), /不应打包/);
  }
});
