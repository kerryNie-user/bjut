import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { disableLegacyNetworkAgent, stageNetworkRuntime } from "./install-launch-agent.mjs";
import { installAllAgents } from "./install-all-agents.mjs";

async function fixture(context) {
  const root = await mkdtemp(join(tmpdir(), "bjut-network-stage-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source");
  const support = join(root, "support");
  for (const name of ["bin", "src", "web"]) {
    mkdirSync(join(source, name), { recursive: true });
    writeFileSync(join(source, name, "fixture"), `new-${name}`);
  }
  writeFileSync(join(source, "package.json"), "{}");
  mkdirSync(join(support, "runtime"), { recursive: true });
  writeFileSync(join(support, "runtime", "old"), "working-runtime");
  mkdirSync(join(support, "BJUT-WiFi.app"), { recursive: true });
  writeFileSync(join(support, "BJUT-WiFi.app", "signature-fixture"), "preserve-identity");
  return { root, source, support };
}

test("stages network modules and watcher without replacing the Wi-Fi authorization app", async (context) => {
  const { source, support } = await fixture(context);
  let target;
  const staged = stageNetworkRuntime(source, support, { buildWatch: destination => {
    target = destination;
    writeFileSync(destination, "compiled-watcher");
    return { executable: destination, rebuilt: true };
  } });
  assert.equal(target, join(support, "network-watch"));
  assert.equal(readFileSync(join(staged.runtime, "src", "fixture"), "utf8"), "new-src");
  assert.equal(existsSync(join(staged.runtime, "old")), false);
  assert.equal(readFileSync(join(support, "BJUT-WiFi.app", "signature-fixture"), "utf8"), "preserve-identity");
});

test("a failed watcher build keeps the previously working runtime", async (context) => {
  const { source, support } = await fixture(context);
  assert.throws(() => stageNetworkRuntime(source, support, { buildWatch: () => { throw new Error("compiler failed"); } }), /compiler failed/);
  assert.equal(readFileSync(join(support, "runtime", "old"), "utf8"), "working-runtime");
  assert.equal(existsSync(join(support, "runtime.next")), false);
});

test("stops the old periodic job before deleting its registration", async (context) => {
  const { root } = await fixture(context);
  const plist = join(root, "Library", "LaunchAgents", "cn.edu.bjut.network.autologin.plist");
  mkdirSync(join(root, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(plist, "legacy");
  const calls = [];
  disableLegacyNetworkAgent({ home: root, uid: 501, run: (command, args) => {
    calls.push([command, args]);
    assert.equal(existsSync(plist), true);
  } });
  assert.deepEqual(calls.map(([, args]) => args[0]), ["print", "bootout"]);
  assert.equal(existsSync(plist), false);
});

test("does not delete the old registration when stopping the job fails", async (context) => {
  const { root } = await fixture(context);
  const plist = join(root, "Library", "LaunchAgents", "cn.edu.bjut.network.autologin.plist");
  mkdirSync(join(root, "Library", "LaunchAgents"), { recursive: true });
  writeFileSync(plist, "legacy");
  assert.throws(() => disableLegacyNetworkAgent({ home: root, uid: 501, run: (_command, args) => {
    if (args[0] === "bootout") throw Object.assign(new Error("stop refused"), { status: 1 });
  } }), /stop refused/);
  assert.equal(existsSync(plist), true);
});

test("a stale unloaded registration can be removed without booting out another service", async (context) => {
  const { root } = await fixture(context);
  const calls = [];
  disableLegacyNetworkAgent({ home: root, uid: 501, run: (_command, args) => {
    calls.push(args);
    throw Object.assign(new Error("not loaded"), { status: 113 });
  } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "print");
});

test("default macOS installation never re-adds the legacy periodic network job", () => {
  const calls = [];
  installAllAgents({ platform: "darwin", nodePath: "/signed/node", run: (_command, args) => calls.push(args) });
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /install-launch-agent\.mjs$/);
  assert.ok(!calls.some(args => args.includes("install-agent")));
});

test("Windows retains its separate network startup integration", () => {
  const calls = [];
  installAllAgents({ platform: "win32", nodePath: "node.exe", run: (_command, args) => calls.push(args) });
  assert.equal(calls.length, 2);
  assert.equal(calls[1][1], "install-agent");
});
