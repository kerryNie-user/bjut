import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { stopWindowsService } from "./install-windows-service.mjs";

const taskName = "GradeArchive";
const runKey = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
export function uninstallWindowsService() {
  if (process.platform !== "win32") throw new Error("Windows 自启动卸载仅支持 Windows");
  const support = join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "GradeArchive");
  const commandPath = join(support, "start-grade-archive.cmd");
  try {
    execFileSync("schtasks.exe", ["/End", "/TN", taskName], { stdio: "ignore", windowsHide: true });
  } catch {
    // The task may not be running or installed.
  }
  try {
    execFileSync("schtasks.exe", ["/Delete", "/TN", taskName, "/F"], { stdio: "inherit", windowsHide: true });
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "status" in error && error.status === 1)) throw error;
  }
  try {
    execFileSync("reg.exe", ["DELETE", runKey, "/v", taskName, "/f"], { stdio: "ignore", windowsHide: true });
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "status" in error && error.status === 1)) throw error;
  }
  stopWindowsService(commandPath);
  rmSync(commandPath, { force: true });
  rmSync(join(support, "start-grade-archive.vbs"), { force: true });
}

const entry = process.argv[1];
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  uninstallWindowsService();
}
