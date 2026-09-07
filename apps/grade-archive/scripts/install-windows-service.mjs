import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve, win32 } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const taskName = "GradeArchive";
const runKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";

function assertSupportedNode() {
  const major = Number(process.versions.node.split(".", 1)[0]);
  if (major < 24) throw new Error(`Windows 自启动需要 Node.js 24 或更高版本，当前为 ${process.versions.node}`);
}

function localAppData() {
  return process.env.LOCALAPPDATA ?? win32.join(homedir(), "AppData", "Local");
}

export function createStartupCommand(nodePath, projectRoot, support) {
  const certificatePath = win32.join(projectRoot, "certificates", "globalsign-rsa-ov-ssl-ca-2018.pem");
  return [
    "@echo off",
    "setlocal",
    "set GRADE_ARCHIVE_SERVE_STATIC=1",
    "set GRADE_ARCHIVE_PORT=80",
    `set GRADE_ARCHIVE_PROJECT_ROOT=${projectRoot}`,
    `set NODE_EXTRA_CA_CERTS=${certificatePath}`,
    `cd /d "${projectRoot}"`,
    ":restart",
    `\"${nodePath}\" \"${win32.join(projectRoot, "dist-server", "server", "index.js")}\" >> \"${win32.join(support, "server.log")}\" 2>> \"${win32.join(support, "server-error.log")}\"`,
    "timeout /t 5 /nobreak > nul",
    "goto restart",
    "",
  ].join("\r\n");
}

export function createHiddenLauncher(commandPath) {
  const escapedCommandPath = commandPath.replaceAll('"', '""');
  return [
    'Set shell = CreateObject("WScript.Shell")',
    `shell.Run "cmd.exe /d /c ""${escapedCommandPath}""", 0, False`,
    "",
  ].join("\r\n");
}

export function createStopCommand(commandPath) {
  const escaped = commandPath.replaceAll("'", "''");
  return [
    `$commandPath = '${escaped}';`,
    `Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'"`,
    "| Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($commandPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 }",
    "| ForEach-Object { & taskkill.exe /PID $_.ProcessId /T /F *> $null }",
  ].join(" ");
}

export function stopWindowsService(commandPath) {
  execFileSync("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    createStopCommand(commandPath),
  ], { stdio: "ignore", windowsHide: true });
}

export function installWindowsService(projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))) {
  if (process.platform !== "win32") throw new Error("Windows 自启动安装仅支持 Windows");
  assertSupportedNode();
  const support = win32.join(localAppData(), "GradeArchive");
  for (const path of ["dist", "dist-server", "node_modules", "certificates"]) {
    if (!existsSync(win32.join(projectRoot, path))) throw new Error(`缺少运行所需目录：${path}；请先执行 pnpm build`);
  }
  mkdirSync(support, { recursive: true });
  const commandPath = win32.join(support, "start-grade-archive.cmd");
  const launcherPath = win32.join(support, "start-grade-archive.vbs");
  stopWindowsService(commandPath);
  try {
    execFileSync("schtasks.exe", ["/End", "/TN", taskName], { stdio: "ignore", windowsHide: true });
  } catch {
    // The legacy task may not be running.
  }
  try {
    execFileSync("schtasks.exe", ["/Delete", "/TN", taskName, "/F"], { stdio: "ignore", windowsHide: true });
  } catch {
    // The legacy task may not be installed.
  }
  writeFileSync(commandPath, createStartupCommand(process.execPath, projectRoot, support), "ascii");
  writeFileSync(launcherPath, createHiddenLauncher(commandPath), "ascii");
  execFileSync("reg.exe", ["ADD", runKey, "/v", taskName, "/t", "REG_SZ", "/d", `wscript.exe \"${launcherPath}\"`, "/f"], {
    stdio: "inherit",
    windowsHide: true,
  });
  const service = spawn("wscript.exe", [launcherPath], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  service.unref();
  return "HKCU Run (hidden)";
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  console.log(installWindowsService());
}
