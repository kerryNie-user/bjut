import { execFileSync } from "node:child_process";

import { LocalDomainServiceError } from "../../domain/errors.js";
import { normalizeLocalDomain } from "./domain.js";

const helperPath = "/Library/PrivilegedHelperTools/cn.local.grade-archive-domain";
const launchAgentLabel = "cn.local.grade-archive";

export interface LocalDomainController {
  applyAndRestart(domain: string): Promise<void>;
}

interface LocalDomainServiceOptions {
  readonly uid?: number;
  readonly helperPath?: string;
  readonly runCommand?: (file: string, args: string[]) => void;
  readonly schedule?: (callback: () => void, delayMs: number) => void;
}

export class LocalDomainService implements LocalDomainController {
  private readonly uid: number;
  private readonly helperPath: string;
  private readonly runCommand: (file: string, args: string[]) => void;
  private readonly schedule: (callback: () => void, delayMs: number) => void;

  constructor(options: LocalDomainServiceOptions = {}) {
    this.uid = options.uid ?? process.getuid?.() ?? -1;
    this.helperPath = options.helperPath ?? helperPath;
    this.runCommand = options.runCommand ?? ((file, args) => { execFileSync(file, args, { stdio: "pipe" }); });
    this.schedule = options.schedule ?? ((callback, delayMs) => { setTimeout(callback, delayMs); });
  }

  async applyAndRestart(value: string): Promise<void> {
    const domain = normalizeLocalDomain(value);
    if (this.uid < 0) throw new Error("无法确定当前用户，不能重启成绩服务");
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
    this.schedule(() => {
      this.runCommand("/bin/launchctl", ["kickstart", "-k", serviceTarget]);
    }, 250);
  }
}
