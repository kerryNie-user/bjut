import { execFile } from "node:child_process";
import { dirname, isAbsolute } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const selectOnMac = `try
  activate
  return POSIX path of (choose file with prompt "选择已下载的学习通资料")
on error number -128
  return ""
end try`;
const selectOnWindows = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.OpenFileDialog
$dialog.Title = '选择已下载的学习通资料'
if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }`;

// The browser never supplies a local path. Only a native picker can grant a new association.
export async function chooseLearningFile(): Promise<string | null> {
  const options = { encoding: "utf8" as const, timeout: 180000, windowsHide: true };
  try {
    let output: string;
    switch (process.platform) {
      case "darwin":
        output = (await run("/usr/bin/osascript", ["-e", selectOnMac], options)).stdout;
        break;
      case "win32":
        output = (await run("powershell.exe", ["-STA", "-NoProfile", "-NonInteractive", "-Command", selectOnWindows], options)).stdout;
        break;
      case "linux":
        output = (await run("zenity", ["--file-selection", "--title=选择已下载的学习通资料"], options)).stdout;
        break;
      default: throw new Error();
    }
    const path = output.replace(/\r?\n$/, "");
    if (!path) return null;
    if (!isAbsolute(path)) throw new Error();
    return path;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    if (failure.killed) throw new Error("文件选择超时，请重新选择");
    if (process.platform === "linux" && Number(failure.code) === 1 && !failure.stderr?.trim()) return null;
    throw new Error("无法打开文件选择窗口，请检查本机桌面权限");
  }
}

export async function revealLearningFile(path: string): Promise<void> {
  if (!isAbsolute(path)) throw new Error("本地文件路径无效");
  const options = { timeout: 10000, windowsHide: true };
  try {
    switch (process.platform) {
      case "darwin": await run("/usr/bin/open", ["-R", path], options); break;
      case "win32": await run("explorer.exe", ["/select,", path], options); break;
      case "linux": await run("xdg-open", [dirname(path)], options); break;
      default: throw new Error();
    }
  } catch { throw new Error("无法在文件夹中显示该文件，请重新查询课程资料"); }
}
