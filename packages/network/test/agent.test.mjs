import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildPlist, buildWindowsCommand, buildWindowsLauncher, buildWindowsStopCommand, installAgent, resolveStableNodePath, uninstallAgent } from "../src/agent.mjs";

test("builds an escaped 60-second per-user LaunchAgent plist", () => {
  const plist = buildPlist({
    nodePath: "/path/with&node",
    entryPath: "/app/<entry>.mjs",
    stdoutPath: "/logs/out.log",
    stderrPath: "/logs/error.log",
  });
  assert.match(plist, /<integer>60<\/integer>/);
  assert.match(plist, /login/);
  assert.match(plist, /--non-interactive/);
  assert.match(plist, /with&amp;node/);
  assert.match(plist, /&lt;entry&gt;/);
});

test("uses the stable Homebrew Node entry instead of a versioned Cellar path", () => {
  const executable = resolveStableNodePath(
    "/opt/homebrew/Cellar/node/26.7.0/bin/node",
    (path) => path === "/opt/homebrew/bin/node",
  );

  assert.equal(executable, "/opt/homebrew/bin/node");
});

test("builds a hidden repeating Windows auto-login launcher", () => {
  const command = buildWindowsCommand({
    nodePath: "C:\\Program Files\\nodejs\\node.exe",
    entryPath: "C:\\app\\bin\\bjut-network.mjs",
    stdoutPath: "C:\\logs\\network.log",
    stderrPath: "C:\\logs\\network-error.log",
  });
  assert.match(command, /login --non-interactive/);
  assert.match(command, /timeout \/t 60/);
  assert.match(command, /goto loop/);
  assert.match(buildWindowsLauncher("C:\\app\\start.cmd"), /, 0, False/);
  const stopCommand = buildWindowsStopCommand("C:\\app's\\start.cmd");
  assert.match(stopCommand, /Get-CimInstance Win32_Process/);
  assert.match(stopCommand, /taskkill\.exe \/PID/);
  assert.match(stopCommand, /C:\\app''s\\start\.cmd/);
});

test("installs and uninstalls a copied runtime", async () => {
  const root = await mkdtemp(join(tmpdir(), "bjut-agent-source-"));
  const home = await mkdtemp(join(tmpdir(), "bjut-agent-home-"));
  await mkdir(join(root, "bin"), { recursive: true });
  await mkdir(join(root, "src"), { recursive: true });
  await mkdir(join(root, "web"), { recursive: true });
  await writeFile(join(root, "web", "index.html"), "<h1>Network</h1>");
  await writeFile(join(root, "bin", "bjut-network.mjs"), "// fixture");
  await writeFile(join(root, "src", "main.mjs"), "// fixture");
  await writeFile(join(root, "package.json"), "{}");
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, args]);
    return { code: command === "/bin/launchctl" && args[0] === "bootout" ? 3 : 0 };
  };

  const installed = await installAgent({ sourceRoot: root, home, nodePath: "/usr/local/bin/node", uid: 501, platform: "darwin", run });
  const plist = await readFile(installed.plistPath, "utf8");
  assert.equal(await readFile(join(installed.runtime, "web", "index.html"), "utf8"), "<h1>Network</h1>");
  assert.match(plist, /StartInterval/);
  assert.match(plist, /Application Support\/BJUT Network\/runtime\/bin\/bjut-network.mjs/);
  assert.ok(calls.some(([, args]) => args[0] === "bootstrap"));

  await uninstallAgent({ home, uid: 501, platform: "darwin", run });
  assert.ok(calls.some(([, args]) => args[0] === "bootout"));
  await assert.rejects(readFile(installed.plistPath, "utf8"));
});
