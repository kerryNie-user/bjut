import assert from "node:assert/strict";
import { test } from "node:test";

import * as dorm from "../src/dorm.mjs";
import { startPortalFixtures } from "./fixtures/portal-fixtures.mjs";

test("discovers runtime dorm settings and logs in with one suffix", async () => {
  const fixture = await startPortalFixtures();
  try {
    const result = await dorm.login({
      portalUrl: fixture.dormUrl,
      credentials: { username: "student", password: "secret" },
      random: () => 1234,
    });
    assert.equal(result.success, true);

    const config = fixture.requests.find((item) => item.path.endsWith("/page/loadConfig"));
    assert.equal(Buffer.from(config.params.wlan_user_ip, "base64").toString(), "10.126.71.103");
    const request = fixture.requests.find((item) => item.path === "/eportal/portal/login");
    assert.equal(request.params.user_account, "student@campus");
    assert.equal(request.params.user_password, "secret");
    assert.equal(request.params.wlan_user_ip, "10.126.71.103");
    assert.equal(request.params.login_method, "1");
    assert.equal(request.params.jsVersion, "4.2.1");
  } finally {
    await fixture.close();
  }
});

test("does not duplicate an existing suffix and supports logout", async () => {
  const fixture = await startPortalFixtures();
  try {
    await dorm.login({
      portalUrl: fixture.dormUrl,
      credentials: { username: "student@campus", password: "secret" },
      random: () => 9,
    });
    const request = fixture.requests.find((item) => item.path === "/eportal/portal/login");
    assert.equal(request.params.user_account, "student@campus");
    const context = await dorm.bootstrap({ portalUrl: fixture.dormUrl, random: () => 9 });
    assert.equal((await dorm.logout({ context, random: () => 9 })).success, true);
  } finally {
    await fixture.close();
  }
});
