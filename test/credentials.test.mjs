import assert from "node:assert/strict";
import { test } from "node:test";

import { CredentialStore, promptCredentials } from "../src/credentials.mjs";

function fakeHelper() {
  let value = null;
  const calls = [];
  return {
    calls,
    run: async (command, input = "") => {
      calls.push({ command, input });
      if (command === "get") {
        return value === null
          ? { code: 2, stdout: "", stderr: "not found" }
          : { code: 0, stdout: value, stderr: "" };
      }
      if (command === "set") {
        value = input;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (command === "delete") {
        value = null;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "bad command" };
    },
  };
}

test("stores, reads, and deletes one credential JSON secret through stdin", async () => {
  const helper = fakeHelper();
  const store = new CredentialStore({ runHelper: helper.run });
  assert.equal(await store.get(), null);
  await store.set({ username: "student", password: "secret" });
  assert.deepEqual(await store.get(), { username: "student", password: "secret" });
  assert.deepEqual(helper.calls.find((call) => call.command === "set"), {
    command: "set",
    input: '{"username":"student","password":"secret"}',
  });
  await store.delete();
  assert.equal(await store.get(), null);
});

test("rejects incomplete and malformed credentials", async () => {
  const helper = fakeHelper();
  const store = new CredentialStore({ runHelper: helper.run });
  await assert.rejects(store.set({ username: "", password: "secret" }), /账号/);
  helper.run = async () => ({ code: 0, stdout: "not-json", stderr: "" });
  const broken = new CredentialStore({ runHelper: helper.run });
  await assert.rejects(broken.get(), /凭据/);
});

test("prompts through injected native dialogs and handles cancellation", async () => {
  const answers = ["student", "secret"];
  const credentials = await promptCredentials({
    promptImpl: async (_message, options) => {
      assert.equal(options.hidden, answers.length === 1);
      return answers.shift();
    },
  });
  assert.deepEqual(credentials, { username: "student", password: "secret" });
  await assert.rejects(
    promptCredentials({ promptImpl: async () => null }),
    /取消/,
  );
});
