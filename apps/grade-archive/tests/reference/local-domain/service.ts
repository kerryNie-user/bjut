import { execFileSync, spawn } from "node:child_process";

import { LocalDomainServiceError } from "../../../src/domain/errors.js";
import { normalizeLocalDomain } from "./domain.js";

const helperPath = "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain";
const launchAgentLabel = "cn.local.grade-archive";

export function createRestartCommand(target: string): string {
  return `/bin/sleep 5; exec /bin/launchctl kickstart -k '${target}'`;
}

export interface LocalDomainController {
  applyAndRestart(domain: string): Promise<void>;
}

interface LocalDomainServiceOptions {
  readonly uid?: number;
  readonly helperPath?: string;
  readonly runCommand?: (file: string, args: string[]) => void;
  readonly queueRestart?: (target: string) => void;
}

export class LocalDomainService implements LocalDomainController {
  private readonly uid: number;
  private readonly helperPath: string;
  private readonly runCommand: (file: string, args: string[]) => void;
  private readonly queueRestart: (target: string) => void;
  private restartPending = false;

  constructor(options: LocalDomainServiceOptions = {}) {
    this.uid = options.uid ?? process.getuid?.() ?? -1;
    this.helperPath = options.helperPath ?? helperPath;
    this.runCommand = options.runCommand ?? ((file, args) => {
      try { execFileSync(file, args, { stdio: "pipe" }); }
      catch (error) {
        // 独立安装包不新增免密规则。用户从设置更改域名时由系统授权。
        if (file !== "/usr/bin/sudo" || this.helperPath !== helperPath) throw error;
        const domain = normalizeLocalDomain(args[3] ?? "");
        execFileSync("/usr/bin/osascript", ["-e",
          `do shell script "${helperPath} apply ${domain}" with administrator privileges`], { stdio: "pipe" });
      }
    });
    this.queueRestart = options.queueRestart ?? ((target) => {
      const child = spawn("/bin/sh", ["-c", createRestartCommand(target)], { detached: true, stdio: "ignore" });
      child.once("error", (error) => console.error("成绩服务重启失败", error));
      child.unref();
    });
  }

  async applyAndRestart(value: string): Promise<void> {
    const domain = normalizeLocalDomain(value);
    if (this.uid < 0) throw new Error("无法确定当前用户，不能重启成绩服务");
    if (this.restartPending) throw new LocalDomainServiceError("SERVICE_RESTART_PENDING", "成绩服务正在重启，请稍后再试");
    const serviceTarget = `gui/${this.uid}/${launchAgentLabel}`;
    try {
      this.runCommand("/bin/launchctl", ["print", serviceTarget]);
    } catch (error) {
      throw new LocalDomainServiceError(
        "SERVICE_RESTART_UNAVAILABLE",
        `成绩后台服务未安装或未运行：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    try {
      this.runCommand("/usr/bin/sudo", ["-n", this.helperPath, "apply", domain]);
    } catch (error) {
      throw new LocalDomainServiceError(
        "PRIVILEGE_HELPER_UNAVAILABLE",
        `无法应用本地域名：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    this.restartPending = true;
    try {
      this.queueRestart(serviceTarget);
    } catch (error) {
      this.restartPending = false;
      throw new LocalDomainServiceError(
        "SERVICE_RESTART_UNAVAILABLE",
        `无法提交服务重启：${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    const reset = setTimeout(() => { this.restartPending = false; }, 10_000);
    reset.unref?.();
  }
}
