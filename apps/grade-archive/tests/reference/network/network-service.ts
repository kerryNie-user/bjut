import { spawn } from "node:child_process";
import { join } from "node:path";

import { z } from "zod";

import { NetworkServiceError } from "../../../src/domain/errors.js";
import { userDataDirectory } from "../platform/paths.js";

const networkStateSchema = z.enum(["online", "captive", "unknown"]);
const networkEnvironmentSchema = z.enum(["campus", "dorm", "unknown"]);
const networkStatusSchema = z.object({
  configured: z.boolean(),
  state: networkStateSchema,
  environment: networkEnvironmentSchema,
  ssid: z.string().min(1).nullable(),
  ssidStatus: z.enum(["available", "restricted", "disconnected", "unavailable"]).optional(),
  wifiConnected: z.boolean().nullable().optional(),
  portalUrl: z.string().nullable().optional(),
  verification: z.enum(["portal", "internet", "unknown"]).optional(),
  checking: z.boolean().optional(),
  error: z.string().optional(),
  authenticating: z.boolean().optional(),
  lastLoginError: z.string().optional(),
  monitorError: z.string().optional(),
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
  snapshot?(force?: boolean): NetworkStatus;
  login(): Promise<NetworkLoginResult>;
  authorizeWifi?(): Promise<{ opened: boolean }>;
  subscribe?(listener: (status: NetworkStatus) => void): () => void;
  startMonitoring?(): void;
  stopMonitoring?(): void;
  credentialsChanged?(): void;
}

interface CommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type NetworkCommand = "status" | "login" | "login-auto" | "wifi-authorization" | "restore-recovery";
export type NetworkCommandRunner = (command: NetworkCommand, onUpdate?: (status: NetworkStatus) => void) => Promise<CommandResult>;

export function resolveNodePath(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  current = process.execPath,
): string {
  return environment.BJUT_NODE_PATH || current;
}

function defaultApiPath(): string {
  return process.env.BJUT_NETWORK_API_PATH || join(userDataDirectory("BJUT Network"), "runtime", "bin", "bjut-network-api.mjs");
}

interface CommandTimeouts {
  readonly statusMs?: number;
  readonly loginMs?: number;
  readonly restoreMs?: number;
  readonly restoreGraceMs?: number;
  readonly getUsername?: () => string | null;
}

export function createRunner(nodePath: string, apiPath: string, timeouts: CommandTimeouts = {}): NetworkCommandRunner {
  const run: NetworkCommandRunner = (command, onUpdate) => new Promise((resolve, reject) => {
    const authenticating = command === "login" || command === "login-auto";
    const environment = timeouts.getUsername
      ? { ...process.env, BJUT_NETWORK_USERNAME: timeouts.getUsername() ?? "" }
      : process.env;
    const child = spawn(nodePath, [apiPath, command === "status" && onUpdate ? "status-stream" : command], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: environment });
    let stdout = "";
    let stderr = "";
    let buffer = "";
    let timedOut = false;
    let finished = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = (error?: Error, result?: CommandResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (killTimer !== null) clearTimeout(killTimer);
      if (error) reject(error);
      else if (result) resolve(result);
    };
    const timeout = authenticating ? timeouts.loginMs ?? 90_000 : command === "restore-recovery" ? timeouts.restoreMs ?? 25_000 : timeouts.statusMs ?? 20_000;
    const timer = setTimeout(() => {
      timedOut = true;
      // Give the CLI time to restore Clash in its signal handler before exiting.
      child.kill("SIGTERM");
      killTimer = setTimeout(() => child.kill("SIGKILL"), authenticating ? timeouts.restoreGraceMs ?? 25_000 : 2_000);
    }, timeout);
    child.stdout.on("data", (chunk) => {
      if (timedOut || finished) return;
      if (!onUpdate) { stdout += chunk; return; }
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        try { const parsed = networkStatusSchema.parse(JSON.parse(line)); stdout = line; onUpdate(parsed); } catch { /* Final validation reports malformed output. */ }
      }
    });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-16_384); });
    child.once("error", error => finish(error));
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      if (killTimer !== null) clearTimeout(killTimer);
      if (finished) return;
      void (async () => {
        if (authenticating) {
          // The owner has exited. Check recovery even for exit 0: a sanitized
          // login result can report restoration failure without a failing exit code.
          const recovery = await run("restore-recovery");
          if (recovery.exitCode !== 0) throw new Error(`Clash 恢复检查失败：${recovery.stderr.trim() || "恢复进程异常退出"}`);
          const value = JSON.parse(recovery.stdout) as { restored?: boolean; reason?: string };
          if (value.reason === "owner_running") throw new Error("Clash 待恢复记录仍由其他认证进程持有，请检查网络状态");
        }
        if (timedOut) throw new Error(authenticating ? "网络操作超时，已完成原网络状态恢复检查" : command === "restore-recovery" ? "Clash 恢复检查超时，请检查代理状态" : "网络操作超时");
        return { exitCode, stdout, stderr };
      })().then(result => finish(undefined, result), error => finish(error instanceof Error ? error : new Error(String(error))));
    });
  });
  return run;
}

export type NetworkWatch = (onChange: () => void, onError: (error: Error) => void, onReady?: () => void) => () => void;

export interface NetworkMonitorEvent {
  readonly event: string;
  readonly trigger?: string;
  readonly automatic?: boolean;
  readonly attempt?: number;
  readonly success?: boolean;
  readonly code?: string;
  readonly durationMs?: number;
  readonly state?: NetworkStatus["state"];
  readonly environment?: NetworkStatus["environment"];
  readonly configured?: boolean;
}

export interface NetworkMonitoringOptions {
  readonly getUsername?: () => string | null;
  readonly watch?: NetworkWatch;
  readonly onEvent?: (event: NetworkMonitorEvent) => void;
  readonly now?: () => number;
  readonly debounceMs?: number;
  readonly watcherRestartMs?: number;
  readonly autoLoginCooldownMs?: number;
  readonly maxAutoLoginAttempts?: number;
}

function createWatch(): NetworkWatch {
  return (onChange, onError, onReady) => {
    const path = process.env.BJUT_NETWORK_WATCH_PATH || join(userDataDirectory("BJUT Network"), "network-watch");
    const child = spawn(path, [], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stopped = false;
    let failed = false;
    let buffer = "";
    const fail = (error: Error) => {
      if (stopped || failed) return;
      failed = true;
      onError(error);
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stopped || failed) return;
      buffer += chunk;
      if (buffer.length > 65_536) { fail(new Error("网络事件消息过大")); child.kill(); return; }
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        try {
          const event = JSON.parse(line)?.event;
          if (event === "network-change") onChange();
          else if (event === "ready") onReady?.();
        } catch { /* Ignore unrelated native diagnostic output. */ }
      }
    });
    // Always drain stderr; native diagnostics must never block the event source.
    child.stderr.resume();
    child.once("error", fail);
    child.once("close", code => fail(new Error(`网络变化监控已退出（${code ?? "信号"}）`)));
    return () => { stopped = true; child.kill(); };
  };
}

function connectionIdentity(status: NetworkStatus): string | null {
  if (status.wifiConnected === false) return null;
  const ssid = status.ssid?.trim().toLowerCase();
  if (ssid === "bjut_wifi") return "campus:wlgn.bjut.edu.cn";
  if (ssid?.startsWith("bjut-sushe-")) return `dorm:${ssid}`;
  if (status.verification === "portal" && status.environment !== "unknown") {
    return status.environment === "campus" ? "campus:wlgn.bjut.edu.cn" : `dorm:${status.portalUrl ?? "verified"}`;
  }
  return null;
}

interface LoginAttempt {
  readonly key: string;
  count: number;
  retryAfter: number;
  blocked: boolean;
}

export class CliNetworkService implements NetworkService {
  private readonly run: NetworkCommandRunner;
  private readonly watch: NetworkWatch;
  private readonly onEvent: (event: NetworkMonitorEvent) => void;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private readonly watcherRestartMs: number;
  private readonly autoLoginCooldownMs: number;
  private readonly maxAutoLoginAttempts: number;
  private cached: NetworkStatus = { configured: false, state: "unknown", environment: "unknown", ssid: null };
  private pending: Promise<NetworkStatus> | null = null;
  private loginPending: Promise<NetworkLoginResult> | null = null;
  private updatedAt = 0;
  private monitoring = false;
  private stopWatcher: (() => void) | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastOnlineKey: string | null = null;
  private watchFailures = 0;
  private queuedRefresh = false;
  private revision = 0;
  private credentialsRevision = 0;
  private refreshTrigger = "manual";
  private pendingFailure: { key: string; message: string } | null = null;
  private lastLoginError: string | undefined;
  private monitorError: string | undefined;
  private loginAttempt: LoginAttempt | null = null;
  private readonly listeners = new Set<(status: NetworkStatus) => void>();

  constructor(
    run: NetworkCommandRunner | undefined = undefined,
    options: NetworkMonitoringOptions = {},
  ) {
    this.run = run ?? createRunner(resolveNodePath(), defaultApiPath(), options.getUsername ? { getUsername: options.getUsername } : {});
    this.watch = options.watch ?? createWatch();
    this.onEvent = options.onEvent ?? (event => console.info(JSON.stringify({ component: "bjut-network", time: new Date().toISOString(), ...event })));
    this.now = options.now ?? Date.now;
    this.debounceMs = options.debounceMs ?? 50;
    this.watcherRestartMs = options.watcherRestartMs ?? 3_000;
    this.autoLoginCooldownMs = options.autoLoginCooldownMs ?? 60_000;
    this.maxAutoLoginAttempts = options.maxAutoLoginAttempts ?? 3;
  }

  private log(event: NetworkMonitorEvent): void {
    try { this.onEvent(event); } catch { /* Logging must never interrupt restoration or authentication. */ }
  }

  private current(): NetworkStatus {
    return {
      ...this.cached,
      checking: this.pending !== null || this.queuedRefresh,
      authenticating: this.loginPending !== null,
      ...(this.lastLoginError ? { lastLoginError: this.lastLoginError } : {}),
      ...(this.monitorError ? { monitorError: this.monitorError } : {}),
    };
  }

  private publish(): void {
    for (const listener of this.listeners) {
      try { listener(this.current()); } catch { /* A closed subscriber cannot break monitoring or authentication. */ }
    }
  }

  subscribe(listener: (status: NetworkStatus) => void): () => void {
    this.listeners.add(listener);
    try { listener(this.current()); } catch { this.listeners.delete(listener); }
    return () => { this.listeners.delete(listener); };
  }

  snapshot(force = false): NetworkStatus {
    if (!this.pending && !this.loginPending && (force || (!this.monitoring && this.now() - this.updatedAt > 10_000))) {
      void this.status().catch(() => {});
    }
    return this.current();
  }

  startMonitoring(): void {
    if (this.monitoring) return;
    this.monitoring = true;
    this.refreshTrigger = "startup";
    this.log({ event: "monitor_started" });
    this.startWatch();
    this.queuedRefresh = true;
    this.drainRefresh();
  }

  stopMonitoring(): void {
    if (this.monitoring) this.log({ event: "monitor_stopped" });
    this.monitoring = false;
    this.stopWatcher?.();
    this.stopWatcher = null;
    if (this.restartTimer !== null) clearTimeout(this.restartTimer);
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.restartTimer = null;
    this.debounceTimer = null;
    this.queuedRefresh = false;
    this.cancelRetry();
  }

  credentialsChanged(): void {
    this.credentialsRevision++;
    this.revision++;
    this.loginAttempt = null;
    this.lastLoginError = undefined;
    this.pendingFailure = null;
    this.cancelRetry();
    this.updatedAt = 0;
    this.refreshTrigger = "credentials-changed";
    this.queuedRefresh = this.monitoring;
    this.cached = { ...this.cached, configured: false };
    this.publish();
    this.drainRefresh();
  }

  private startWatch(): void {
    if (!this.monitoring) return;
    let failedSynchronously = false;
    try {
      const stop = this.watch(() => {
        if (!this.monitoring) return;
        this.cancelRetry();
        this.refreshTrigger = "network-change";
        this.log({ event: "network_change" });
        this.revision++;
        this.watchFailures = 0;
        this.monitorError = undefined;
        this.queuedRefresh = true;
        this.publish();
        if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
        this.debounceTimer = setTimeout(() => {
          this.debounceTimer = null;
          this.drainRefresh();
        }, this.debounceMs);
        this.debounceTimer.unref?.();
      }, error => {
        failedSynchronously = true;
        this.watcherFailed(error);
      }, () => {
        if (!this.monitoring) return;
        this.monitorError = undefined;
        this.watchFailures = 0;
        this.log({ event: "watch_ready" });
        this.publish();
      });
      if (failedSynchronously || !this.monitoring) stop();
      else this.stopWatcher = stop;
    } catch (error) {
      this.watcherFailed(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private watcherFailed(error: Error): void {
    if (!this.monitoring) return;
    this.stopWatcher?.();
    this.stopWatcher = null;
    this.monitorError = `网络变化监控暂不可用：${error.message}`;
    this.log({ event: "watch_failed", code: "WATCHER_UNAVAILABLE" });
    this.publish();
    if (this.restartTimer !== null) return;
    const delay = Math.min(this.watcherRestartMs * 2 ** Math.min(this.watchFailures++, 6), 60_000);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.startWatch();
      this.refreshTrigger = "watcher-restart";
      // A restart may have missed changes while the watcher was unavailable.
      this.queuedRefresh = true;
      this.drainRefresh();
    }, delay);
    this.restartTimer.unref?.();
  }

  private drainRefresh(): void {
    if (!this.queuedRefresh || this.pending || this.loginPending || this.debounceTimer !== null) return;
    void this.status().catch(() => {});
  }

  status(): Promise<NetworkStatus> {
    if (this.pending) return this.pending;
    if (this.loginPending) return this.loginPending.catch(() => {}).then(() => this.status());
    this.queuedRefresh = false;
    if (this.debounceTimer !== null) clearTimeout(this.debounceTimer);
    this.debounceTimer = null;
    const revision = this.revision;
    const started = this.now();
    this.log({ event: "check_started", trigger: this.refreshTrigger });
    this.refreshTrigger = "manual";
    let completed: NetworkStatus | undefined;
    this.pending = Promise.resolve().then(() => this.execute("status", networkStatusSchema, status => {
      if (revision !== this.revision) return;
      this.cached = status;
      // A newly identified Wi-Fi already owns this snapshot, even while its
      // portal check is pending. Unknown identity alone preserves failure locks.
      this.recordConnection(status);
      this.publish();
      // A known captive Wi-Fi plus saved credentials is sufficient to start the
      // current-network-only CLI. Do not wait for unrelated Internet probes.
      this.maybeAuthenticate(status);
    })).then(status => {
      if (revision !== this.revision) {
        this.log({ event: "check_finished", success: false, code: "SUPERSEDED", durationMs: this.now() - started });
        return this.current();
      }
      completed = status;
      this.cached = status;
      this.recordConnection(status);
      this.log({ event: "check_finished", success: true, state: status.state, environment: status.environment, configured: status.configured, durationMs: this.now() - started });
      return status;
    }, error => {
      if (revision === this.revision) this.cached = { ...this.cached, state: "unknown", error: error.message };
      this.log({ event: "check_finished", success: false, code: "CHECK_FAILED", durationMs: this.now() - started });
      throw error;
    }).finally(() => {
      this.updatedAt = this.now();
      this.pending = null;
      this.publish();
      this.drainRefresh();
      if (completed && !this.queuedRefresh && !this.pending && this.debounceTimer === null) this.maybeAuthenticate(completed, true);
    });
    this.publish();
    return this.pending;
  }

  private recordConnection(status: NetworkStatus): void {
    const key = connectionIdentity(status);
    if (status.wifiConnected === false || (key && key !== this.loginAttempt?.key) || (!key && status.ssid !== null) || (status.state === "online" && key && status.verification === "portal")) {
      this.loginAttempt = null;
      this.lastLoginError = undefined;
      this.cancelRetry();
    }
    if (status.wifiConnected === false || (key && key !== this.lastOnlineKey) || (!key && status.ssid !== null)) this.lastOnlineKey = null;
    if (status.state === "online" && key) this.lastOnlineKey = key;
    if (this.pendingFailure) {
      if (key === this.pendingFailure.key && status.state !== "online") {
        this.lastLoginError = this.pendingFailure.message;
        this.pendingFailure = null;
      } else if (status.wifiConnected === false || key || status.ssid !== null) this.pendingFailure = null;
    }
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private scheduleRetry(): void {
    const attempt = this.loginAttempt;
    if (!this.monitoring || !attempt || attempt.blocked || attempt.count >= this.maxAutoLoginAttempts || this.retryTimer !== null) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.monitoring || this.loginAttempt !== attempt) return;
      this.refreshTrigger = "authentication-retry";
      // Re-detect the current connection first; never authenticate a stale target.
      this.queuedRefresh = true;
      this.publish();
      this.drainRefresh();
    }, Math.max(1, attempt.retryAfter - this.now()));
    this.retryTimer.unref?.();
  }

  private maybeAuthenticate(status: NetworkStatus, final = false): void {
    if (!this.monitoring || this.loginPending || this.queuedRefresh || this.debounceTimer !== null || !status.configured || status.state !== "captive") return;
    const key = connectionIdentity(status);
    if (!key) return;
    if (!final && this.lastOnlineKey === key && status.verification !== "portal") return;
    if (this.loginAttempt?.key !== key) this.loginAttempt = { key, count: 0, retryAfter: 0, blocked: false };
    const attempt = this.loginAttempt;
    if (attempt.blocked || attempt.count >= this.maxAutoLoginAttempts) return;
    if (this.now() < attempt.retryAfter) { this.scheduleRetry(); return; }
    attempt.count++;
    attempt.retryAfter = this.now() + this.autoLoginCooldownMs;
    void this.runLogin(true).catch(() => {});
  }

  login(): Promise<NetworkLoginResult> {
    return this.runLogin(false);
  }

  private runLogin(automatic: boolean): Promise<NetworkLoginResult> {
    if (this.loginPending) return this.loginPending;
    this.cancelRetry();
    const loginKey = connectionIdentity(this.cached);
    const credentialsRevision = this.credentialsRevision;
    const started = this.now();
    this.log({ event: "authentication_started", automatic, attempt: this.loginAttempt?.count ?? 1 });
    const revision = ++this.revision; // Ignore stale status output produced before authentication began.
    this.lastLoginError = undefined;
    this.pendingFailure = null;
    this.loginPending = Promise.resolve().then(() => this.execute(automatic ? "login-auto" : "login", networkLoginSchema))
      .then(result => {
        // A completed operation for the previous account must not block the
        // replacement credentials or publish its rejection into the new state.
        if (credentialsRevision !== this.credentialsRevision) return result;
        if (revision === this.revision) this.cached = { ...this.cached, state: result.state, environment: result.environment };
        if (result.success) { this.lastLoginError = undefined; this.lastOnlineKey = loginKey; }
        else {
          if (revision === this.revision) this.lastLoginError = result.message;
          else if (loginKey) this.pendingFailure = { key: loginKey, message: result.message };
          this.recordLoginFailure(result.code, loginKey);
        }
        this.log({ event: "authentication_finished", automatic, success: result.success, ...(result.code ? { code: result.code } : {}), durationMs: this.now() - started });
        return result;
      }, error => {
        if (credentialsRevision !== this.credentialsRevision) throw error;
        const message = error instanceof Error ? error.message : String(error);
        if (revision === this.revision) this.lastLoginError = message;
        else if (loginKey) this.pendingFailure = { key: loginKey, message };
        this.recordLoginFailure(undefined, loginKey);
        this.log({ event: "authentication_finished", automatic, success: false, code: "COMMAND_FAILED", durationMs: this.now() - started });
        throw error;
      }).finally(() => {
        this.updatedAt = 0;
        this.loginPending = null;
        this.refreshTrigger = "authentication-finished";
        this.queuedRefresh = this.monitoring || !automatic;
        this.publish();
        this.drainRefresh();
      });
    this.publish();
    return this.loginPending;
  }

  private recordLoginFailure(code: string | undefined, key: string | null): void {
    if (!key) return;
    if (this.loginAttempt?.key !== key) this.loginAttempt = { key, count: 1, retryAfter: 0, blocked: false };
    this.loginAttempt.retryAfter = this.now() + this.autoLoginCooldownMs;
    if (["credential_rejected", "setup_required", "account_suffix_mismatch", "unsupported_login_method", "login_failed"].includes(code ?? "")) this.loginAttempt.blocked = true;
    this.scheduleRetry();
  }

  authorizeWifi(): Promise<{ opened: boolean }> {
    return this.execute("wifi-authorization", z.object({ opened: z.boolean() }));
  }

  private async execute<T>(command: NetworkCommand, schema: z.ZodType<T>, onUpdate?: (status: NetworkStatus) => void): Promise<T> {
    let result: CommandResult;
    try {
      result = await this.run(command, onUpdate);
    } catch (error) {
      throw new NetworkServiceError(`网络服务调用失败：${error instanceof Error ? error.message : String(error)}`, { cause: error });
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
