import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { project, serverBinary } from "./build-server.mjs";
test("开发环境和登录启动项都指向原生服务", () => {
  assert.equal(serverBinary(project, "darwin"), join(project, "backend", "target", "release", "bjut-server"));
  assert.equal(
    serverBinary(project, "win32"),
    join(project, "backend", "target", "release", "bjut-server.exe"),
  );
  const pkg = JSON.parse(readFileSync(join(project, "package.json")));
  assert.match(pkg.scripts["dev:server"], /^cargo run --locked /);
  assert.doesNotMatch(pkg.scripts.build, /tsc|tsx|dist-server/);
  for (const name of ["fastify", "@fastify/static", "cheerio", "undici"])
    assert.equal(pkg.dependencies[name], undefined);
});
test("磁盘映像和命令行安装复用 Rust 升级流程", () => {
  const program = readFileSync(join(project, "scripts/macos/Installer.swift"), "utf8");
  assert.match(program, /Helpers\/bjut-server/);
  assert.match(program, /--install"/);
  assert.doesNotMatch(program, /Helpers\/node|\.mjs/);
  const script = readFileSync(join(project, "scripts/macos/install-launch-agent.mjs"), "utf8");
  assert.match(script, /--install-no-open/);
  assert.match(script, /buildNativeRuntime/);
});
