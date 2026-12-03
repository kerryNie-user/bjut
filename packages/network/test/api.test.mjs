import assert from "node:assert/strict";
import { test } from "node:test";

import { runNetworkApi } from "../src/api.mjs";

test("returns network status without exposing credentials", async () => {
  const result = await runNetworkApi("status", {
    service: {
      status: async () => ({ configured: true, state: "captive", environment: "dorm" }),
    },
  });

  assert.deepEqual(result, { configured: true, state: "captive", environment: "dorm" });
  assert.doesNotMatch(JSON.stringify(result), /student|secret/);
});

test('automatic login only authorizes the current network while manual login allows preparation', async () => {
  const calls = [];
  const service = { login: async options => { calls.push(options); return { success: true }; } };
  await runNetworkApi('login-auto', { service });
  await runNetworkApi('login', { service });
  assert.deepEqual(calls, [{ automatic: true }, { prepare: true }]);
});

test("returns a failed login result without throwing", async () => {
  const result = await runNetworkApi("login", {
    service: {
      login: async () => ({
        success: false,
        state: "captive",
        environment: "campus",
        code: "setup_required",
        message: "请先保存账号和密码。",
      }),
    },
  });

  assert.equal(result.success, false);
  assert.equal(result.code, "setup_required");
});
