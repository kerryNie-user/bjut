import assert from "node:assert/strict";
import { test } from "node:test";

import { createLogger, redactSecrets } from "../src/log.mjs";

test("writes timestamped single-line logs with searchable fields", () => {
  const lines = [];
  const logger = createLogger(
    { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    { now: () => new Date("2026-08-30T12:34:56.000Z") },
  );

  logger.log("网络探测完成", {
    ssid: "bjut wifi",
    state: "unknown",
    failures: ["probe timeout", "probe unreachable"],
  });

  assert.equal(
    lines[0],
    "2026-08-30T12:34:56.000Z INFO 网络探测完成 [ssid=bjut wifi] [state=unknown] [failures=probe timeout | probe unreachable]",
  );
});

test("redacts secret fields and strips query parameters from logged URLs", () => {
  const lines = [];
  const logger = createLogger(
    { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    { now: () => new Date("2026-08-30T12:34:56.000Z") },
  );

  logger.error("认证失败", {
    password: "secret",
    portalUrl: "http://wlgn.bjut.edu.cn/drcom/login?DDDDD=student&upass=secret",
  });

  assert.equal(
    lines[0],
    "2026-08-30T12:34:56.000Z ERROR 认证失败 [password=REDACTED] [portalUrl=http://wlgn.bjut.edu.cn/drcom/login]",
  );
  assert.doesNotMatch(lines[0], /student|secret|upass|DDDDD/);
});

test("redacts credential values embedded in a remote error message", () => {
  assert.equal(
    redactSecrets("user student failed with secret", ["student", "secret"]),
    "user REDACTED failed with REDACTED",
  );
});
