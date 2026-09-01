import { spawn } from "node:child_process";
import { join } from "node:path";

import { z } from "zod";

import { NetworkServiceError } from "../../domain/errors.js";
import { userDataDirectory } from "../platform/paths.js";

const networkStateSchema = z.enum(["online", "captive", "unknown"]);
const networkEnvironmentSchema = z.enum(["campus", "dorm", "unknown"]);
const networkStatusSchema = z.object({
  configured: z.boolean(),
  state: networkStateSchema,
  environment: networkEnvironmentSchema,
  ssid: z.string().min(1).nullable(),
});
const networkLoginSchema = z.object({
  success: z.boolean(),
  state: networkStateSchema,
  environment: networkEnvironmentSchema,
  message: z.string(),
  code: z.string().optional(),
});

export type NetworkStatus = z.infer<typeof networkStatusSchema>;
export type NetworkLoginResult = z.infer<typeof networkLoginSchema>;

export interface NetworkService {
  status(): Promise<NetworkStatus>;
  login(): Promise<NetworkLoginResult>;
}

interface CommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

type NetworkCommandRunner = (command: "status" | "login") => Promise<CommandResult>;

export function resolveNodePath(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  current = process.execPath,
): string {
  return environment.BJUT_NODE_PATH || current;
}

function defaultApiPath(): string {
  return join(userDataDirectory("BJUT Network"), "runtime", "bin", "bjut-network-api.mjs");
}

function createRunner(nodePath: string, apiPath: string): NetworkCommandRunner {
  return (command) => new Promise((resolve, reject) => {
    const child = spawn(nodePath, [apiPath, command], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
  });
}

export class CliNetworkService implements NetworkService {
  private readonly run: NetworkCommandRunner;

  constructor(run: NetworkCommandRunner = createRunner(resolveNodePath(), defaultApiPath())) {
    this.run = run;
  }

  async status(): Promise<NetworkStatus> {
    return this.execute("status", networkStatusSchema);
  }

  async login(): Promise<NetworkLoginResult> {
    return this.execute("login", networkLoginSchema);
  }

  private async execute<T>(command: "status" | "login", schema: z.ZodType<T>): Promise<T> {
    let result: CommandResult;
    try {
      result = await this.run(command);
    } catch (error) {
      throw new NetworkServiceError(`无法启动网络服务：${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (result.exitCode !== 0) {
      throw new NetworkServiceError(`网络服务执行失败：${result.stderr.trim() || `退出码 ${result.exitCode ?? "未知"}`}`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(result.stdout);
    } catch (error) {
      throw new NetworkServiceError("网络服务返回了无效 JSON", { cause: error });
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new NetworkServiceError(`网络服务响应结构不匹配：${parsed.error.message}`, { cause: parsed.error });
    return parsed.data;
  }
}
