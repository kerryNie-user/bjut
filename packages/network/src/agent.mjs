import { existsSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { runProcess } from "./credentials.mjs";

export const LABEL = "cn.edu.bjut.network.autologin";
export const DEFAULT_SOURCE_ROOT = fileURLToPath(new URL("..", import.meta.url));

export function resolveStableNodePath(nodePath = process.execPath, exists = existsSync) {
  const match = nodePath.match(/^(.+)\/Cellar\/(node(?:@[^/]+)?)\/[^/]+\/bin\/node$/);
  if (match === null) return nodePath;
  const [, prefix, formula] = match;
  const candidates = formula === "node"
    ? [join(prefix, "bin", "node"), join(prefix, "opt", formula, "bin", "node")]
    : [join(prefix, "opt", formula, "bin", "node"), join(prefix, "bin", "node")];
  return candidates.find(exists) ?? nodePath;
}

function xml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function buildPlist({ nodePath, entryPath, stdoutPath, stderrPath, interval = 60 }) {
  const argument = (value) => `    <string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${[nodePath, entryPath, "login", "--non-interactive"].map(argument).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>${interval}</integer>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(stdoutPath)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(stderrPath)}</string>
</dict>
</plist>
`;
}

function paths(home) {
  const support = join(home, "Library", "Application Support", "BJUT Network");
  return {
    support,
    runtime: join(support, "runtime"),
    plistPath: join(home, "Library", "LaunchAgents", `${LABEL}.plist`),
    stdoutPath: join(home, "Library", "Logs", "BJUT Network.log"),
    stderrPath: join(home, "Library", "Logs", "BJUT Network.error.log"),
  };
}

export async function installAgent({
  sourceRoot = DEFAULT_SOURCE_ROOT,
  home = homedir(),
  nodePath = resolveStableNodePath(),
  uid = process.getuid(),
  run = (command, args) => runProcess(command, args),
} = {}) {
  const target = paths(home);
  await mkdir(target.support, { recursive: true, mode: 0o700 });
  await rm(target.runtime, { recursive: true, force: true });
  await mkdir(target.runtime, { recursive: true, mode: 0o700 });
  for (const item of ["bin", "src", "package.json"]) {
    await cp(join(sourceRoot, item), join(target.runtime, item), { recursive: true });
  }
  await mkdir(dirname(target.plistPath), { recursive: true });
  await mkdir(dirname(target.stdoutPath), { recursive: true });
  const plist = buildPlist({
    nodePath,
    entryPath: join(target.runtime, "bin", "bjut-network.mjs"),
    stdoutPath: target.stdoutPath,
    stderrPath: target.stderrPath,
  });
  await writeFile(target.plistPath, plist, { mode: 0o644 });
  await run("/bin/launchctl", ["bootout", `gui/${uid}`, target.plistPath]);
  const loaded = await run("/bin/launchctl", ["bootstrap", `gui/${uid}`, target.plistPath]);
  if (loaded.code !== 0) throw new Error("LaunchAgent 加载失败");
  return target;
}

export async function uninstallAgent({
  home = homedir(),
  uid = process.getuid(),
  run = (command, args) => runProcess(command, args),
} = {}) {
  const target = paths(home);
  await run("/bin/launchctl", ["bootout", `gui/${uid}`, target.plistPath]);
  await rm(target.plistPath, { force: true });
  await rm(target.runtime, { recursive: true, force: true });
  return target;
}
