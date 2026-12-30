import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const networkService = "cn.local.grade-archive.network";
const windowsCredentialPath = join(
  process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
  "GradeArchive",
  "network-protected.json",
);
const utf8Console = "[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);";
const protectCommand = [
  utf8Console,
  "Add-Type -AssemblyName System.Security;",
  "$value=[Console]::In.ReadToEnd();",
  "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect(",
  "[Text.Encoding]::UTF8.GetBytes($value),$null,",
  "[Security.Cryptography.DataProtectionScope]::CurrentUser))",
].join("");
const unprotectCommand = [
  utf8Console,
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
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("系统命令执行超时")); }, executable === "/usr/bin/osascript" ? 120_000 : 15_000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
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
  return result.stdout.replace(/\r?\n$/, "");
}

function accountFrom(result) {
  const match = `${result.stdout}\n${result.stderr}`.match(/"acct"<blob>="([^"]+)"/);
  return match?.[1] ?? null;
}

export class CredentialStore {
  constructor({
    platform = process.platform,
    selectedUsername = process.env.BJUT_NETWORK_USERNAME,
    runSecurity = (args, input) => runProcess("/usr/bin/security", args, input),
    credentialPath = windowsCredentialPath,
    runDpapiImpl = runDpapi,
  } = {}) {
    this.platform = platform;
    this.selectedUsername = selectedUsername;
    this.runSecurity = runSecurity;
    this.credentialPath = credentialPath;
    this.runDpapi = runDpapiImpl;
  }

  async username() {
    // The app selects the account in its settings; never fall back to another
    // Keychain/DPAPI entry when that selected account is missing.
    const selected = this.selectedUsername?.trim();
    if (selected === "") return null;
    if (this.platform === "win32") {
      const stored = await readCredentialFile(this.credentialPath);
      if (selected !== undefined) return Object.hasOwn(stored, selected) ? selected : null;
      const usernames = Object.keys(stored);
      return usernames.at(-1) ?? null;
    }
    const result = await this.runSecurity(["find-generic-password", "-s", networkService,
      ...(selected === undefined ? [] : ["-a", selected])]);
    if (result.code === 44) return null;
    if (result.code !== 0) throw new Error("无法查询校园网钥匙串");
    if (selected !== undefined) return selected;
    const username = accountFrom(result);
    if (username === null || username.trim() === "") throw new Error("校园网钥匙串凭据无效");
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
      "find-generic-password", "-s", networkService, "-a", username, "-g",
    ]);
    if (result.code !== 0) throw new Error("无法读取校园网钥匙串");
    // security -g distinguishes UTF-8 bytes from a literal hex-looking password.
    const raw = result.stderr.replace(/\r?\n$/, "");
    const text = /^password: "(.*)"$/.exec(raw);
    const bytes = /^password: 0x((?:[a-fA-F0-9]{2})+)(?:\s|$)/.exec(raw);
    const password = text?.[1] ?? (bytes ? Buffer.from(bytes[1], "hex").toString("utf8") : "");
    const credentials = { username, password };
    if (!valid(credentials)) throw new Error("校园网钥匙串凭据无效");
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
    // Keep the secret out of process arguments, including when it contains quotes.
    if (/["\\\r\n\0]/.test(credentials.username)) throw new Error("校园网账号无效");
    const encoded = Buffer.from(credentials.password, "utf8").toString("hex");
    const result = await this.runSecurity(["-i"],
      `add-generic-password -U -s ${networkService} -a "${credentials.username}" -X ${encoded}\n`);
    if (result.code !== 0 || result.stderr) throw new Error("无法将凭据保存到校园网钥匙串");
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
      "delete-generic-password", "-s", networkService, "-a", username,
    ]);
    if (result.code !== 0 && result.code !== 44) throw new Error("无法删除校园网钥匙串凭据");
  }
}

export async function nativePrompt(message, { hidden = false, platform = process.platform, run = runProcess } = {}) {
  if (platform === "win32") {
    const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new()
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$options = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'BJUT Network'
$form.ClientSize = New-Object System.Drawing.Size(380, 140)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$label = New-Object System.Windows.Forms.Label
$label.Text = $options.message
$label.SetBounds(16, 16, 348, 24)
$inputBox = New-Object System.Windows.Forms.TextBox
$inputBox.SetBounds(16, 46, 348, 24)
$inputBox.UseSystemPasswordChar = [bool]$options.hidden
$ok = New-Object System.Windows.Forms.Button
$ok.Text = 'OK'
$ok.SetBounds(198, 92, 80, 28)
$ok.DialogResult = 'OK'
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.SetBounds(284, 92, 80, 28)
$cancel.DialogResult = 'Cancel'
$form.Controls.AddRange(@($label, $inputBox, $ok, $cancel))
$form.AcceptButton = $ok
$form.CancelButton = $cancel
try {
  if ($form.ShowDialog() -eq 'OK') { [Console]::Write((ConvertTo-Json -InputObject $inputBox.Text -Compress)) }
  else { [Console]::Write('null') }
} finally { $form.Dispose() }
`;
    const result = await run("powershell.exe", ["-NoLogo", "-NoProfile", "-STA", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], JSON.stringify({ message, hidden }));
    if (result.code !== 0) throw new Error("无法打开 Windows 凭据对话框");
    return JSON.parse(result.stdout.replace(/^\uFEFF/, ""));
  }
  const escaped = message.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const script = `text returned of (display dialog "${escaped}" default answer ""${hidden ? " with hidden answer" : ""} buttons {"取消", "确定"} default button "确定" with title "BJUT Network")`;
  const result = await run("/usr/bin/osascript", ["-e", script]);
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
