import assert from "node:assert/strict";
import { test } from "node:test";

import { buildUrl, fetchText, isTransportError, parseJsonp } from "../src/protocol.mjs";

test("parses JSONP and rejects malformed responses", () => {
  assert.deepEqual(parseJsonp('dr1003({"result":1,"msg":"ok"});'), {
    result: 1,
    msg: "ok",
  });
  assert.throws(() => parseJsonp("not jsonp"), /JSONP/);
});

test('keeps safe transport metadata while removing credential-bearing error text', async () => {
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EACCES', 'EPERM']) {
    await assert.rejects(fetchText('http://example.invalid/?upass=secret', {
      fetchImpl: async () => { throw Object.assign(new Error('student secret URL'), { code }); },
    }), error => {
      assert.equal(error.code, code);
      assert.equal(isTransportError(error), ['ECONNRESET', 'ETIMEDOUT'].includes(code));
      assert.doesNotMatch(error.message, /student|secret/);
      return true;
    });
  }
  assert.equal(isTransportError(new Error('Invalid JSONP response')), false);
});

test("builds encoded query strings without changing the base", () => {
  const url = new URL(buildUrl("http://10.0.0.1:801", "/eportal/login", {
    user_account: "student@campus",
    empty: "",
  }));
  assert.equal(url.origin, "http://10.0.0.1:801");
  assert.equal(url.pathname, "/eportal/login");
  assert.equal(url.searchParams.get("user_account"), "student@campus");
  assert.equal(url.searchParams.get("empty"), "");
});
