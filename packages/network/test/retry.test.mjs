import assert from "node:assert/strict";
import { test } from "node:test";

import { retryLogin } from "../src/retry.mjs";

test('account suffix mismatches and unsupported methods stop after one attempt', async () => {
  for (const code of ['account_suffix_mismatch', 'unsupported_login_method', 'login_failed']) {
    let attempts = 0;
    const result = await retryLogin(async () => { attempts++; return { success: false, code }; }, {
      sleep: async () => { throw new Error('terminal errors must not retry'); },
    });
    assert.equal(result.code, code);
    assert.equal(attempts, 1);
  }
});

test('retryable busy and timeout results remain bounded', async () => {
  for (const code of ['portal_busy', 'portal_timeout']) {
    let attempts = 0;
    await retryLogin(async () => { attempts++; return { success: false, code }; }, { sleep: async () => {} });
    assert.equal(attempts, 3);
  }
});

test("retries transient failures up to three attempts", async () => {
  let attempts = 0;
  const sleeps = [];
  const result = await retryLogin(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("temporary");
      return { success: true };
    },
    { sleep: async (delay) => sleeps.push(delay), delays: [10, 20] },
  );
  assert.equal(result.success, true);
  assert.equal(attempts, 3);
  assert.deepEqual(sleeps, [10, 20]);
});

test("does not retry explicit credential rejection", async () => {
  let attempts = 0;
  const result = await retryLogin(async () => {
    attempts += 1;
    return { success: false, credentialRejected: true, message: "密码错误" };
  });
  assert.equal(result.success, false);
  assert.equal(attempts, 1);
});
