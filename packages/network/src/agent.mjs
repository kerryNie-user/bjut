import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

import { runProcess } from "./credentials.mjs";

export const LABEL = "cn.edu.bjut.network.autologin";
export const WINDOWS_RUN_NAME = "BJUTNetworkAutoLogin";
export const DEFAULT_SOURCE_ROOT = fileURLToPath(new URL("..", import.meta.url));

export function resolveStableNodePath(nodePath = process.execPath, exists = existsSync) {
  const match = nodePath.match(/^(.+)\/Cellar\/(node(?:@[^/]+)?)\/[^/]+\/bin\/node$/);
  if (match === null) return nodePath;
  const [, prefix, formula] = match;
  const candidates = formula === "node"
    ? [posix.join(prefix, "bin", "node"), posix.join(prefix, "opt", formula, "bin", "node")]
    : [posix.join(prefix, "opt", formula, "bin", "node"), posix.join(prefix, "bin", "node")];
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

export function buildWindowsCommand({ nodePath, entryPath, stdoutPath, stderrPath, interval = 60 }) {
  return [
    "@echo off",
    "setlocal",
    ":loop",
    `\"${nodePath}\" \"${entryPath}\" login --non-interactive >> \"${stdoutPath}\" 2>> \"${stderrPath}\"`,
    `timeout /t ${interval} /nobreak > nul`,
    "goto loop",
    "",
  ].join("\r\n");
}

export function buildWindowsLauncher(commandPath) {
  const escaped = commandPath.replaceAll('"', '""');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run "cmd.exe /d /c ""${escaped}""", 0, False`,
    "",
  ].join("\r\n");
}

export function buildWindowsStopCommand(commandPath) {
  const escaped = commandPath.replaceAll("'", "''");
  return [
    `$commandPath = '${escaped}';`,
    `Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'"`,
    "| Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($commandPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 }",
    "| ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F *> $null }",
  ].join(" ");
}

export function stopWindowsAgent(commandPath, run = execFileSync) {
  run("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    buildWindowsStopCommand(commandPath),
  ], { stdio: "ignore", windowsHide: true });
}

export function installWindowsAgent({ sourceRoot = DEFAULT_SOURCE_ROOT, nodePath = process.execPath } = {}) {
  const support = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "BJUT Network");
  const runtime = join(support, "runtime");
  const commandPath = join(support, "start-bjut-network.cmd");
  stopWindowsAgent(commandPath);
  rmSync(runtime, { recursive: true, force: true });
  mkdirSync(runtime, { recursive: true });
  for (const item of ["bin", "src", "web", "package.json"]) {
    cpSync(join(sourceRoot, item), join(runtime, item), { recursive: true });
  }
  const launcherPath = join(support, "start-bjut-network.vbs");
  writeFileSync(commandPath, buildWindowsCommand({
    nodePath,
    entryPath: join(runtime, "bin", "bjut-network.mjs"),
    stdoutPath: join(support, "network.log"),
    stderrPath: join(support, "network-error.log"),
  }), "ascii");
  writeFileSync(launcherPath, buildWindowsLauncher(commandPath), "ascii");
  execFileSync("reg.exe", [
    "ADD", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", WINDOWS_RUN_NAME,
    "/t", "REG_SZ", "/d", `wscript.exe \"${launcherPath}\"`, "/f",
  ], { stdio: "ignore", windowsHide: true });
  const child = spawn("wscript.exe", [launcherPath], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return { support, runtime, commandPath, launcherPath };
}

export function disableWindowsAgent({ home = homedir(), run = execFileSync } = {}) {
  const support = join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "BJUT Network");
  const commandPath = join(support, "start-bjut-network.cmd");
  try {
    run("reg.exe", [
      "DELETE", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", WINDOWS_RUN_NAME, "/f",
    ], { stdio: "ignore", windowsHide: true });
  } catch (error) {
    if (!(error && typeof error === "object" && "status" in error && error.status === 1)) throw error;
  }
  stopWindowsAgent(commandPath, run);
  return { support, commandPath };
}

export function uninstallWindowsAgent({ home = homedir() } = {}) {
  const { support, commandPath } = disableWindowsAgent({ home });
  rmSync(join(support, "runtime"), { recursive: true, force: true });
  rmSync(commandPath, { force: true });
  rmSync(join(support, "start-bjut-network.vbs"), { force: true });
  return { support };
}

function paths(home) {
  const support = posix.join(home, "Library", "Application Support", "BJUT Network");
  return {
    support,
    runtime: posix.join(support, "runtime"),
    plistPath: posix.join(home, "Library", "LaunchAgents", `${LABEL}.plist`),
    stdoutPath: posix.join(home, "Library", "Logs", "BJUT Network.log"),
    stderrPath: posix.join(home, "Library", "Logs", "BJUT Network.error.log"),
  };
}

export async function installAgent({
  sourceRoot = DEFAULT_SOURCE_ROOT,
  home = homedir(),
  nodePath = resolveStableNodePath(),
  uid = typeof process.getuid === "function" ? process.getuid() : 0,
  platform = process.platform,
  run = (command, args) => runProcess(command, args),
} = {}) {
  if (platform === "win32") return installWindowsAgent({ sourceRoot, nodePath });
  const target = paths(home);
  await mkdir(target.support, { recursive: true, mode: 0o700 });
  await rm(target.runtime, { recursive: true, force: true });
  await mkdir(target.runtime, { recursive: true, mode: 0o700 });
  for (const item of ["bin", "src", "web", "package.json"]) {
    await cp(join(sourceRoot, item), join(target.runtime, item), { recursive: true });
  }
  await mkdir(dirname(target.plistPath), { recursive: true });
  await mkdir(dirname(target.stdoutPath), { recursive: true });
  const plist = buildPlist({
    nodePath,
    entryPath: posix.join(target.runtime, "bin", "bjut-network.mjs"),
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
  uid = typeof process.getuid === "function" ? process.getuid() : 0,
  platform = process.platform,
  run = (command, args) => runProcess(command, args),
} = {}) {
  if (platform === "win32") return uninstallWindowsAgent({ home });
  const target = paths(home);
  await run("/bin/launchctl", ["bootout", `gui/${uid}`, target.plistPath]);
  await rm(target.plistPath, { force: true });
  await rm(target.runtime, { recursive: true, force: true });
  return target;
}
