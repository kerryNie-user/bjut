import assert from "node:assert/strict";
import { test } from "node:test";

import { retryLogin } from "../src/retry.mjs";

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
