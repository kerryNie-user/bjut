import { spawn } from "node:child_process";

const gradeArchiveService = "cn.local.grade-archive";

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
    const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

function accountFrom(result) {
  const match = `${result.stdout}\n${result.stderr}`.match(/"acct"<blob>="([^"]+)"/);
  return match?.[1] ?? null;
}

export class CredentialStore {
  constructor({
    runSecurity = (args) => runProcess("/usr/bin/security", args),
  } = {}) {
    this.runSecurity = runSecurity;
  }

  async username() {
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
    const result = await this.runSecurity([
      "add-generic-password", "-U", "-s", gradeArchiveService,
      "-a", credentials.username, "-w", credentials.password,
    ]);
    if (result.code !== 0) throw new Error("无法将凭据保存到成绩系统钥匙串");
  }

  async delete() {
    const username = await this.username();
    if (username === null) return;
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
