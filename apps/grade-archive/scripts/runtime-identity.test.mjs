import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWifiHelper } from "../../../packages/network/scripts/build-wifi-helper.mjs";
import { buildNetworkWatch } from "../../../packages/network/scripts/build-network-watch.mjs";

test(
  "网络监听器合并唤醒事件，抑制休眠和无活动显示器的后台唤醒",
  { skip: process.platform !== "darwin" },
  (context) => {
    const root = mkdtempSync(join(tmpdir(), "bjut-watch-fixture-"));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const { executable } = buildNetworkWatch(join(root, "network-watch"));
    const result = JSON.parse(execFileSync(executable, ["--self-test"], { encoding: "utf8", timeout: 5000 }));
    assert.equal(result.event, "self-test-passed");
    assert.ok(result.cases >= 19);
  },
);

test(
  "Wi-Fi 后台检查从进程启动时就隐藏 Dock 图标，同版本保留授权工具身份",
  { skip: process.platform !== "darwin" },
  (context) => {
    const root = mkdtempSync(join(tmpdir(), "bjut-wifi-fixture-"));
    context.after(() => rmSync(root, { recursive: true, force: true }));
    const bundle = join(root, "BJUT Wi-Fi.app");
    const helper = buildWifiHelper(bundle);
    const plist = readFileSync(join(bundle, "Contents/Info.plist"), "utf8");
    assert.match(plist, /<key>LSUIElement<\/key>\s*<true\s*\/>/);
    assert.match(plist, /cn\.edu\.bjut\.network\.wifi-helper/);
    assert.equal(helper.rebuilt, true);
    assert.equal(buildWifiHelper(bundle).rebuilt, false);
  },
);
