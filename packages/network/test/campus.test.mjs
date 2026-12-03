import assert from "node:assert/strict";
import { test } from "node:test";

import * as campus from "../src/campus.mjs";
import { startPortalFixtures } from "./fixtures/portal-fixtures.mjs";

test("logs in to the legacy campus portal without a dorm suffix", async () => {
  const fixture = await startPortalFixtures();
  try {
    const result = await campus.login({
      portalUrl: fixture.base,
      credentials: { username: "student", password: "secret" },
      random: () => 1234,
    });
    assert.equal(result.success, true);
    const request = fixture.requests.find((item) => item.path === "/drcom/login");
    assert.equal(request.params.DDDDD, "student");
    assert.equal(request.params.upass, "secret");
    assert.equal(request.params["0MKKey"], "123456");
    assert.equal(request.params.terminal_type, "1");
  } finally {
    await fixture.close();
  }
});

test('direct-only requests preserve physical errors and never fall through to the system route', async () => {
  for (const outcome of ['permission', 'transport', 'malformed']) {
    let systemCalls = 0;
    await assert.rejects(campus.login({
      credentials: { username: 'student', password: 'secret' },
      directOnly: true,
      fetchImpl: async () => { systemCalls++; return new Response('bjut1({"result":1})'); },
      directFetchImpl: async () => {
        if (outcome === 'malformed') return new Response('not jsonp');
        throw Object.assign(new Error('physical failed'), { code: outcome === 'permission' ? 'EPERM' : 'ETIMEDOUT' });
      },
    }), error => outcome === 'malformed' ? /JSONP/.test(error.message) : error.code === (outcome === 'permission' ? 'EPERM' : 'ETIMEDOUT'));
    assert.equal(systemCalls, 0);
  }
});

test("checks and logs out of the legacy portal", async () => {
  const fixture = await startPortalFixtures();
  try {
    assert.equal((await campus.status({ portalUrl: fixture.base, random: () => 1 })).online, false);
    assert.equal((await campus.logout({ portalUrl: fixture.base, random: () => 1 })).success, true);
  } finally {
    await fixture.close();
  }
});

test("uses the physical Wi-Fi route before a TUN-managed system request", async () => {
  const calls = [];
  const result = await campus.login({
    portalUrl: "http://wlgn.bjut.edu.cn/",
    credentials: { username: "student", password: "secret" },
    fetchImpl: async () => {
      calls.push("tun");
      throw new DOMException("timed out", "TimeoutError");
    },
    directFetchImpl: async () => {
      calls.push("wifi");
      return new Response('bjut1({"result":1,"msg":"ok"})');
    },
    random: () => 1,
  });

  assert.equal(result.success, true);
  assert.equal(result.transport, "physical_wifi");
  assert.deepEqual(calls, ["wifi"]);
});
