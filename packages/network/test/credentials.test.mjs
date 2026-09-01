import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CredentialStore, promptCredentials } from "../src/credentials.mjs";

function fakeSecurity() {
  let credentials = null;
  const calls = [];
  return {
    calls,
    run: async (args) => {
      calls.push([...args]);
      if (args[0] === "find-generic-password" && args.includes("-w")) {
        return credentials === null
          ? { code: 44, stdout: "", stderr: "not found" }
          : { code: 0, stdout: `${credentials.password}\n`, stderr: "" };
      }
      if (args[0] === "find-generic-password") {
        return credentials === null
          ? { code: 44, stdout: "", stderr: "not found" }
          : { code: 0, stdout: `\"acct\"<blob>=\"${credentials.username}\"`, stderr: "" };
      }
      if (args[0] === "add-generic-password") {
        credentials = {
          username: args[args.indexOf("-a") + 1],
          password: args[args.indexOf("-w") + 1],
        };
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "delete-generic-password") {
        credentials = null;
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "bad command" };
    },
  };
}

test("stores, reads, and deletes the Grade Archive credential", async () => {
  const security = fakeSecurity();
  const store = new CredentialStore({ platform: "darwin", runSecurity: security.run });
  assert.equal(await store.get(), null);
  await store.set({ username: "student", password: "secret" });
  assert.deepEqual(await store.get(), { username: "student", password: "secret" });
  assert.deepEqual(security.calls[1], [
    "add-generic-password", "-U", "-s", "cn.local.grade-archive", "-a", "student", "-w", "secret",
  ]);
  await store.delete();
  assert.equal(await store.get(), null);
});

test("rejects incomplete and malformed credentials", async () => {
  const security = fakeSecurity();
  const store = new CredentialStore({ platform: "darwin", runSecurity: security.run });
  await assert.rejects(store.set({ username: "", password: "secret" }), /账号/);
  security.run = async () => ({ code: 0, stdout: "not-a-keychain-item", stderr: "" });
  const broken = new CredentialStore({ platform: "darwin", runSecurity: security.run });
  await assert.rejects(broken.get(), /凭据/);
});

test("shares the Windows DPAPI credential file with Grade Archive", async () => {
  const root = await mkdtemp(join(tmpdir(), "bjut-windows-credentials-"));
  const path = join(root, "credentials.json");
  const runDpapiImpl = async (command, value) => command.includes("Unprotect(")
    ? Buffer.from(value, "base64").toString("utf8")
    : Buffer.from(value, "utf8").toString("base64");
  const store = new CredentialStore({ platform: "win32", credentialPath: path, runDpapiImpl });

  await store.set({ username: "student", password: "secret" });

  assert.deepEqual(await store.get(), { username: "student", password: "secret" });
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    student: Buffer.from("secret", "utf8").toString("base64"),
  });
  await store.delete();
  assert.equal(await store.get(), null);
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
