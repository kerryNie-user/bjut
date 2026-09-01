import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const gradeArchiveService = "cn.local.grade-archive";
const windowsCredentialPath = join(
  process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
  "GradeArchive",
  "credentials.json",
);
const protectCommand = [
  "Add-Type -AssemblyName System.Security;",
  "$value=[Console]::In.ReadToEnd();",
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(",
  "[Text.Encoding]::UTF8.GetBytes($value),$null,",
  "[Security.Cryptography.DataProtectionScope]::CurrentUser))",
].join("");
const unprotectCommand = [
  "Add-Type -AssemblyName System.Security;",
  "$value=[Console]::In.ReadToEnd();",
  "[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect(",
  "[Convert]::FromBase64String($value),$null,",
  "[Security.Cryptography.DataProtectionScope]::CurrentUser))",
].join("");

function valid(credentials) {
  return (
    credentials &&
    typeof credentials.username === "string" &&
    credentials.username.trim() !== "" &&
    typeof credentials.password === "string" &&
    credentials.password !== ""
  );
}

export function runProcess(executable, args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function readCredentialFile(path) {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch (error) {
    if (error?.code === "ENOENT") return {};
    throw new Error("无法读取 Windows 凭据文件", { cause: error });
  }
}

async function writeCredentialFile(path, credentials) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.next`;
  try {
    await writeFile(temporary, `${JSON.stringify(credentials)}\n`, { encoding: "utf8", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function runDpapi(command, value) {
  const result = await runProcess(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    value,
  );
  if (result.code !== 0) throw new Error(result.stderr.trim() || `PowerShell 退出码 ${result.code}`);
  return result.stdout.trimEnd();
}

function accountFrom(result) {
  const match = `${result.stdout}\n${result.stderr}`.match(/"acct"<blob>="([^"]+)"/);
  return match?.[1] ?? null;
}

export class CredentialStore {
  constructor({
    platform = process.platform,
    runSecurity = (args) => runProcess("/usr/bin/security", args),
    credentialPath = windowsCredentialPath,
    runDpapiImpl = runDpapi,
  } = {}) {
    this.platform = platform;
    this.runSecurity = runSecurity;
    this.credentialPath = credentialPath;
    this.runDpapi = runDpapiImpl;
  }

  async username() {
    if (this.platform === "win32") {
      const usernames = Object.keys(await readCredentialFile(this.credentialPath));
      return usernames.at(-1) ?? null;
    }
    const result = await this.runSecurity(["find-generic-password", "-s", gradeArchiveService]);
    if (result.code === 44) return null;
    if (result.code !== 0) throw new Error("无法查询成绩系统钥匙串");
    const username = accountFrom(result);
    if (username === null || username.trim() === "") throw new Error("成绩系统钥匙串凭据无效");
    return username;
  }

  async get() {
    const username = await this.username();
    if (username === null) return null;
    if (this.platform === "win32") {
      const encrypted = (await readCredentialFile(this.credentialPath))[username];
      if (typeof encrypted !== "string" || encrypted.length === 0) throw new Error("Windows 凭据无效");
      const credentials = { username, password: await this.runDpapi(unprotectCommand, encrypted) };
      if (!valid(credentials)) throw new Error("Windows 凭据无效");
      return credentials;
    }
    const result = await this.runSecurity([
      "find-generic-password", "-s", gradeArchiveService, "-a", username, "-w",
    ]);
    if (result.code !== 0) throw new Error("无法读取成绩系统钥匙串");
    const credentials = { username, password: result.stdout.replace(/\r?\n$/, "") };
    if (!valid(credentials)) throw new Error("成绩系统钥匙串凭据无效");
    return credentials;
  }

  async set(credentials) {
    if (!valid(credentials)) throw new Error("账号和密码不能为空");
    if (this.platform === "win32") {
      const encrypted = await this.runDpapi(protectCommand, credentials.password);
      if (encrypted.length === 0) throw new Error("DPAPI 返回了空值");
      const stored = await readCredentialFile(this.credentialPath);
      stored[credentials.username] = encrypted;
      await writeCredentialFile(this.credentialPath, stored);
      return;
    }
    const result = await this.runSecurity([
      "add-generic-password", "-U", "-s", gradeArchiveService,
      "-a", credentials.username, "-w", credentials.password,
    ]);
    if (result.code !== 0) throw new Error("无法将凭据保存到成绩系统钥匙串");
  }

  async delete() {
    const username = await this.username();
    if (username === null) return;
    if (this.platform === "win32") {
      const stored = await readCredentialFile(this.credentialPath);
      delete stored[username];
      await writeCredentialFile(this.credentialPath, stored);
      return;
    }
    const result = await this.runSecurity([
      "delete-generic-password", "-s", gradeArchiveService, "-a", username,
    ]);
    if (result.code !== 0 && result.code !== 44) throw new Error("无法删除成绩系统钥匙串凭据");
  }
}

export async function nativePrompt(message, { hidden = false } = {}) {
  const escaped = message.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const script = `text returned of (display dialog "${escaped}" default answer ""${hidden ? " with hidden answer" : ""} buttons {"取消", "确定"} default button "确定" with title "BJUT Network")`;
  const result = await runProcess("/usr/bin/osascript", ["-e", script]);
  return result.code === 0 ? result.stdout.replace(/\r?\n$/, "") : null;
}

export async function promptCredentials({ promptImpl = nativePrompt } = {}) {
  const username = await promptImpl("请输入校园网账号", { hidden: false });
  if (username === null) throw new Error("已取消凭据设置");
  const password = await promptImpl("请输入校园网密码", { hidden: true });
  if (password === null) throw new Error("已取消凭据设置");
  const credentials = { username: username.trim(), password };
  if (!valid(credentials)) throw new Error("账号和密码不能为空");
  return credentials;
}
