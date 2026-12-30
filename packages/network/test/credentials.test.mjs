import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CredentialStore, nativePrompt, promptCredentials } from "../src/credentials.mjs";

test("Windows native prompt preserves Unicode and password whitespace and supports cancellation", async () => {
  const answer = " 密码 ' $value `test` ";
  const calls = [];
  const run = async (...args) => {
    calls.push(args);
    return { code: 0, stdout: JSON.stringify(answer) };
  };
  assert.equal(await nativePrompt("密码", { hidden: true, platform: "win32", run }), answer);
  assert.equal(calls[0][0], "powershell.exe");
  assert.deepEqual(JSON.parse(calls[0][2]), { message: "密码", hidden: true });
  assert.ok(!calls[0][1].join(" ").includes(answer));
  assert.equal(await nativePrompt("账号", { platform: "win32", run: async () => ({ code: 0, stdout: "null" }) }), null);
  await assert.rejects(nativePrompt("账号", { platform: "win32", run: async () => ({ code: 1, stdout: "" }) }), /Windows/);
});

function fakeSecurity() {
  let credentials = null;
  const calls = [];
  return {
    calls,
    run: async (args, input) => {
      calls.push([...args]);
      if (args[0] === "find-generic-password" && args.includes("-g")) {
        return credentials === null
          ? { code: 44, stdout: "", stderr: "not found" }
          : { code: 0, stdout: "", stderr: 'password: "' + credentials.password + '"\n' };
      }
      if (args[0] === "find-generic-password") {
        return credentials === null
          ? { code: 44, stdout: "", stderr: "not found" }
          : { code: 0, stdout: `\"acct\"<blob>=\"${credentials.username}\"`, stderr: "" };
      }
      if (args[0] === "-i") {
        const match = /^add-generic-password -U -s cn\.local\.grade-archive\.network -a "([^"]+)" -X ([0-9a-f]+)\n$/.exec(input);
        assert.ok(match);
        credentials = { username: match[1], password: Buffer.from(match[2], "hex").toString("utf8") };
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

test("isolates campus network credentials and keeps passwords out of command arguments", async () => {
  const security = fakeSecurity();
  const store = new CredentialStore({ platform: "darwin", runSecurity: security.run });
  assert.equal(await store.get(), null);
  await store.set({ username: "student", password: "secret" });
  assert.deepEqual(await store.get(), { username: "student", password: "secret" });
  assert.deepEqual(security.calls[1], ["-i"]);
  assert.ok(security.calls.filter(a => a[0] !== "-i").every(args => args.includes("cn.local.grade-archive.network")));
  assert.ok(!JSON.stringify(security.calls).includes("secret"));
  await assert.rejects(store.set({username: 'bad"\nname', password: "secret"}), /账号/);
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

test("uses the selected account even when an older Keychain entry is returned by an unscoped lookup", async () => {
  const calls = [];
  const entries = { old: "old-password", current: "current-password" };
  const store = new CredentialStore({
    platform: "darwin", selectedUsername: "current",
    runSecurity: async args => {
      calls.push(args);
      const account = args.includes("-a") ? args[args.indexOf("-a") + 1] : "old";
      return args.includes("-g")
        ? { code: 0, stderr: 'password: "' + entries[account] + '"\n', stdout: "" }
        : { code: 0, stderr: "", stdout: '"acct"<blob>="' + account + '"' };
    },
  });
  assert.deepEqual(await store.get(), { username: "current", password: "current-password" });
  assert.ok(calls.every(args => args.includes("-a") && args[args.indexOf("-a") + 1] === "current"));
});

test("an unset or missing selected account never falls back to another saved credential", async () => {
  let calls = 0;
  const runSecurity = async args => {
    calls++;
    assert.ok(args.includes("-a"));
    return { code: 44, stdout: "", stderr: "not found" };
  };
  assert.equal(await new CredentialStore({ platform: "darwin", selectedUsername: "", runSecurity }).get(), null);
  assert.equal(calls, 0);
  assert.equal(await new CredentialStore({ platform: "darwin", selectedUsername: "missing", runSecurity }).get(), null);
  assert.equal(calls, 1);
});

test("shares only the campus network DPAPI store with the desktop app", async () => {
  const root = await mkdtemp(join(tmpdir(), "bjut-windows-credentials-"));
  const path = join(root, "network-protected.json");
  const runDpapiImpl = async (command, value) => command.includes("Unprotect(")
    ? Buffer.from(value, "base64").toString("utf8")
    : Buffer.from(value, "utf8").toString("base64");
  const store = new CredentialStore({ platform: "win32", credentialPath: path, runDpapiImpl });

  await store.set({ username: "student", password: "secret" });

  await store.set({ username: "other", password: "other-secret" });
  const selected = new CredentialStore({ platform: "win32", selectedUsername: "student", credentialPath: path, runDpapiImpl });
  assert.deepEqual(await selected.get(), { username: "student", password: "secret" });
  const missing = new CredentialStore({ platform: "win32", selectedUsername: "missing", credentialPath: path, runDpapiImpl });
  assert.equal(await missing.get(), null);
  await new CredentialStore({ platform: "win32", selectedUsername: "other", credentialPath: path, runDpapiImpl }).delete();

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

test("distinguishes UTF-8 keychain bytes from a literal hex password", async () => {
  for (const password of [" 密码Δ ", "abc12345"]) {
    const hex = Buffer.from(password).toString("hex");
    const item = password.startsWith(" ") ? "0x" + hex : '"' + password + '"';
    const store = new CredentialStore({
      platform: "darwin", selectedUsername: "test",
      runSecurity: async args => ({ code: 0, stdout: "", stderr: args.includes("-g") ? "password: " + item : "" }),
    });
    assert.deepEqual(await store.get(), { username: "test", password });
  }
});
