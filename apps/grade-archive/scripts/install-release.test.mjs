import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceRuntime, targetDomain, waitForRemoval } from "./install-release.mjs";
import { createRootInstaller } from "./install-local-domain.mjs";

test("新装默认使用 bjut.com，升级保留已应用的域名", () => {
  assert.equal(targetDomain(""), "bjut.com");
  assert.equal(targetDomain("Grades.Local\n"), "grades.local");
  for (const value of ["http://example.org", "a.b/?x", "127.0.0.1", "a..b", "a.b\nopen"]) {
    assert.throws(() => targetDomain(value));
  }
});

test("更新时等待 launchd 注销旧服务", async () => {
  let polls = 0;
  await waitForRemoval("gui/501/test", () => ++polls < 3);
  assert.equal(polls, 3);
});

test("独立安装器配置域名和自启动时不写入免密规则", () => {
  const script = createRootInstaller({ helper: "helper", config: "proxy", plist: "plist" });
  assert.match(script, /domain='bjut.com'/);
  assert.match(script, /launchctl bootstrap system/);
  assert.doesNotMatch(script, /sudoers|visudo|NOPASSWD/);
});

test("启动检测失败后恢复原有程序、移除新增运行时并保留用户数据", async context => {
  const root = mkdtempSync(join(tmpdir(), "bjut-release-test-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const path = name => join(root, name);
  for (const name of ["old", "new", "nextNode", "grades.sqlite"]) writeFileSync(path(name), name);
  let stopped = false;
  await assert.rejects(replaceRuntime([[path("new"), path("old")], [path("nextNode"), path("node")]], root,
    async () => {
      assert.equal(readFileSync(path("old"), "utf8"), "new");
      throw new Error("health failed");
    }, () => { stopped = true; }), /health failed/);
  assert.equal(stopped, true);
  assert.equal(readFileSync(path("old"), "utf8"), "old");
  assert.equal(existsSync(path("node")), false);
  assert.equal(readFileSync(path("grades.sqlite"), "utf8"), "grades.sqlite");
});
