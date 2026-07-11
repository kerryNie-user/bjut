import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const DEFAULT_HELPER_PATH = fileURLToPath(
  new URL("../bin/keychain-helper", import.meta.url),
);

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

export class CredentialStore {
  constructor({
    helperPath = DEFAULT_HELPER_PATH,
    runHelper = (command, input) => runProcess(helperPath, [command], input),
  } = {}) {
    this.runHelper = runHelper;
  }

  async get() {
    const result = await this.runHelper("get", "");
    if (result.code === 2) return null;
    if (result.code !== 0) throw new Error("无法从钥匙串读取凭据");
    try {
      const credentials = JSON.parse(result.stdout);
      if (!valid(credentials)) throw new Error("invalid");
      return credentials;
    } catch {
      throw new Error("钥匙串中的凭据格式无效");
    }
  }

  async set(credentials) {
    if (!valid(credentials)) throw new Error("账号和密码不能为空");
    const result = await this.runHelper("set", JSON.stringify(credentials));
    if (result.code !== 0) throw new Error("无法将凭据保存到钥匙串");
  }

  async delete() {
    const result = await this.runHelper("delete", "");
    if (![0, 2].includes(result.code)) throw new Error("无法删除钥匙串凭据");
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
