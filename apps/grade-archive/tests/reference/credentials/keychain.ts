import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { CredentialStoreError } from "../../../src/domain/errors.js";
import { WindowsCredentialStore } from "./windows.js";

const execFileAsync = promisify(execFile);
const defaultService = "cn.local.grade-archive";

export interface CredentialStore {
  save(username: string, password: string): Promise<void>;
  read(username: string): Promise<string>;
  has(username: string): Promise<boolean>;
  delete(username: string): Promise<void>;
}

interface SecurityResult {
  readonly stdout: string;
}

export type SecurityRunner = (args: readonly string[]) => Promise<SecurityResult>;

export class SecurityCommandError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function errorExitCode(error: unknown): number | null {
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  return typeof error.code === "number" ? error.code : null;
}

async function runSecurity(args: readonly string[]): Promise<SecurityResult> {
  try {
    const result = await execFileAsync("/usr/bin/security", [...args], { encoding: "utf8" });
    return { stdout: result.stdout };
  } catch (error) {
    const exitCode = errorExitCode(error);
    // execFile 错误包含命令参数，写入失败时不能把密码带入日志。
    if (args[0] === "add-generic-password") throw new SecurityCommandError(exitCode ?? -1, "钥匙串写入失败");
    if (exitCode === null) throw error;
    throw new SecurityCommandError(exitCode, error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

export class KeychainCredentialStore implements CredentialStore {
  constructor(
    private readonly runner: SecurityRunner = runSecurity,
    private readonly service = defaultService,
  ) {}

  async save(username: string, password: string): Promise<void> {
    try {
      await this.runner([
        "add-generic-password",
        "-U",
        "-s",
        this.service,
        "-a",
        username,
        "-w",
        password,
      ]);
    } catch (error) {
      throw this.wrap(error, "无法写入 macOS 钥匙串");
    }
  }

  async read(username: string): Promise<string> {
    try {
      const result = await this.runner([
        "find-generic-password",
        "-s",
        this.service,
        "-a",
        username,
        "-w",
      ]);
      const password = result.stdout.trimEnd();
      if (password.length === 0) {
        throw new CredentialStoreError("钥匙串返回了空密码");
      }
      return password;
    } catch (error) {
      if (error instanceof CredentialStoreError) throw error;
      throw this.wrap(error, "无法读取 macOS 钥匙串");
    }
  }

  async has(username: string): Promise<boolean> {
    try {
      await this.runner(["find-generic-password", "-s", this.service, "-a", username]);
      return true;
    } catch (error) {
      if (error instanceof SecurityCommandError && error.exitCode === 44) return false;
      throw this.wrap(error, "无法查询 macOS 钥匙串");
    }
  }

  async delete(username: string): Promise<void> {
    try {
      await this.runner(["delete-generic-password", "-s", this.service, "-a", username]);
    } catch (error) {
      if (error instanceof SecurityCommandError && error.exitCode === 44) return;
      throw this.wrap(error, "无法删除 macOS 钥匙串凭据");
    }
  }

  private wrap(error: unknown, message: string): CredentialStoreError {
    return new CredentialStoreError(message, { cause: error });
  }
}

export function createCredentialStore(): CredentialStore {
  if (process.platform === "win32") return new WindowsCredentialStore();
  if (process.platform === "darwin") return new KeychainCredentialStore();
  throw new CredentialStoreError("当前系统不支持安全凭据存储");
}
