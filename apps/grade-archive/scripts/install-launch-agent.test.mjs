import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { createLaunchAgentPlist, resolveStableNodePath, stageRuntime } from "./install-launch-agent.mjs";

test("launch agent starts the built server without credentials", () => {
  const plist = createLaunchAgentPlist("/usr/local/bin/node", "/tmp/grade-archive");

  assert.match(plist, /<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plist, /<string>\/tmp\/grade-archive\/dist-server\/server\/index\.js<\/string>/);
  assert.match(plist, /<key>WorkingDirectory<\/key>\s*<string>\/tmp\/grade-archive<\/string>/);
  assert.match(
    plist,
    /<key>NODE_EXTRA_CA_CERTS<\/key>\s*<string>\/tmp\/grade-archive\/certificates\/globalsign-rsa-ov-ssl-ca-2018\.pem<\/string>/,
  );
  assert.match(plist, /<key>BJUT_NODE_PATH<\/key>\s*<string>\/usr\/local\/bin\/node<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.doesNotMatch(plist, /password|secret|Cookie/i);
});

test("uses the stable Homebrew Node entry instead of a versioned Cellar path", () => {
  const executable = resolveStableNodePath(
    "/opt/homebrew/Cellar/node/26.7.0/bin/node",
    (path) => path === "/opt/homebrew/bin/node",
  );

  assert.equal(executable, "/opt/homebrew/bin/node");
});

test("staged pnpm links survive the atomic runtime rename", { skip: process.platform === "win32" }, async (context) => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "grade-archive-agent-")));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const runtime = join(root, "runtime");
  const packageDirectory = join(project, "node_modules", ".pnpm", "fastify", "node_modules", "fastify");
  mkdirSync(join(project, "dist"), { recursive: true });
  mkdirSync(join(project, "dist-server"), { recursive: true });
  mkdirSync(join(project, "certificates"), { recursive: true });
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}\n");
  writeFileSync(join(project, "certificates", "ca.pem"), "certificate\n");
  writeFileSync(join(packageDirectory, "package.json"), "{}\n");
  symlinkSync(packageDirectory, join(project, "node_modules", "fastify"));

  stageRuntime(project, runtime);

  const stagedTarget = readlinkSync(join(runtime, "node_modules", "fastify"));
  assert.equal(
    resolve(dirname(join(runtime, "node_modules", "fastify")), stagedTarget),
    join(runtime, "node_modules", ".pnpm", "fastify", "node_modules", "fastify"),
  );
  assert.doesNotMatch(stagedTarget, /runtime\.next/);
  assert.equal(readFileSync(join(runtime, "certificates", "ca.pem"), "utf8"), "certificate\n");
});

test("stages dependencies from a workspace root", { skip: process.platform === "win32" }, async (context) => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "grade-archive-workspace-")));
  context.after(async () => rm(root, { recursive: true, force: true }));
  const project = join(root, "apps", "grade-archive");
  const runtime = join(root, "runtime");
  const packageDirectory = join(root, "node_modules", ".pnpm", "fastify", "node_modules", "fastify");
  mkdirSync(join(project, "node_modules", ".pnpm"), { recursive: true });
  mkdirSync(join(project, "dist"), { recursive: true });
  mkdirSync(join(project, "dist-server"), { recursive: true });
  mkdirSync(join(project, "certificates"), { recursive: true });
  mkdirSync(packageDirectory, { recursive: true });
  writeFileSync(join(project, "package.json"), "{}\n");
  writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
  writeFileSync(join(project, "certificates", "ca.pem"), "certificate\n");
  writeFileSync(join(packageDirectory, "package.json"), "{}\n");
  symlinkSync(packageDirectory, join(project, "node_modules", "fastify"));

  stageRuntime(project, runtime);

  const stagedTarget = readlinkSync(join(runtime, "node_modules", "fastify"));
  assert.equal(
    resolve(dirname(join(runtime, "node_modules", "fastify")), stagedTarget),
    join(runtime, "node_modules", ".pnpm", "fastify", "node_modules", "fastify"),
  );
  assert.equal(readFileSync(join(runtime, "node_modules", ".pnpm", "fastify", "node_modules", "fastify", "package.json"), "utf8"), "{}\n");
});
