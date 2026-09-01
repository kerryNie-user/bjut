import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { test } from "node:test";

function run(command, args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test("ships working help, Finder launchers, and native validation", async () => {
  const help = await run(process.execPath, ["bin/bjut-network.mjs", "--help"]);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /install-agent/);
  for (const path of ["bjut-network.command", "bjut-network-setup.command", "bjut-network-web.command", "bin/keychain-helper"]) {
    await access(path);
  }
  assert.match(await readFile("bjut-network-setup.command", "utf8"), /bjut-network\.mjs setup/);
  assert.match(await readFile("bjut-network-web.command", "utf8"), /bjut-network\.mjs web/);
  if (process.platform === "darwin") {
    const helper = await run(
      "bin/keychain-helper",
      ["validate"],
      '{"username":"fixture","password":"fixture-secret"}',
    );
    assert.equal(helper.code, 0);
    assert.equal(helper.stdout.trim(), "ok");
  }
});
