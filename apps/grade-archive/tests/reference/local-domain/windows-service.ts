import { readFileSync, writeFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { LocalDomainServiceError } from "../../../src/domain/errors.js";
import { userDataDirectory } from "../platform/paths.js";
import { normalizeLocalDomain } from "./domain.js";
import type { LocalDomainController } from "./service.js";

interface WindowsLocalDomainOptions {
  readonly hostsPath?: string;
  readonly domainPath?: string;
  readonly queueRestart?: () => void;
}

function defaultHostsPath(): string {
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "drivers", "etc", "hosts");
}

export class WindowsLocalDomainService implements LocalDomainController {
  private readonly hostsPath: string;
  private readonly domainPath: string;
  private readonly queueRestart: () => void;

  constructor(options: WindowsLocalDomainOptions = {}) {
    this.hostsPath = options.hostsPath ?? defaultHostsPath();
    this.domainPath = options.domainPath ?? join(userDataDirectory("GradeArchive"), "domain");
    this.queueRestart = options.queueRestart ?? (() => {
      const timer = setTimeout(() => process.exit(0), 500);
      timer.unref();
    });
  }

  async applyAndRestart(value: string): Promise<void> {
    const domain = normalizeLocalDomain(value);
    const hosts = readFileSync(this.hostsPath, "utf8");
    const mapped = hosts.split(/\r?\n/).some((line) => {
      const content = line.replace(/#.*/, "").trim().split(/\s+/);
      return content[0] === "127.0.0.1" && content.slice(1).includes(domain);
    });
    if (!mapped) {
      throw new LocalDomainServiceError(
        "PRIVILEGE_HELPER_UNAVAILABLE",
        `本地域名 ${domain} 尚未写入 hosts，请以管理员身份运行安装脚本`,
      );
    }
    mkdirSync(dirname(this.domainPath), { recursive: true });
    writeFileSync(this.domainPath, `${domain}\n`, "utf8");
    this.queueRestart();
  }
}
