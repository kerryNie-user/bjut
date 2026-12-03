import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CliNetworkService, createRunner, resolveNodePath, type NetworkStatus, type NetworkWatch } from "./network-service.js";

describe("CliNetworkService", () => {
  it("selects the latest configured username on every child spawn and explicitly clears an inherited selection", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bjut-network-account-"));
    const script = join(directory, "api.mjs");
    await writeFile(script, "process.stdout.write(JSON.stringify({ selected: process.env.BJUT_NETWORK_USERNAME }));");
    vi.stubEnv("BJUT_NETWORK_USERNAME", "legacy-fixture");
    let selected: string | null = "first-fixture";
    try {
      const run = createRunner(process.execPath, script, { getUsername: () => selected });
      expect(JSON.parse((await run("status")).stdout)).toEqual({ selected: "first-fixture" });
      selected = "second-fixture";
      expect(JSON.parse((await run("status")).stdout)).toEqual({ selected: "second-fixture" });
      selected = null;
      expect(JSON.parse((await run("status")).stdout)).toEqual({ selected: "" });
    } finally { vi.unstubAllEnvs(); await rm(directory, { recursive: true, force: true }); }
  });

  it("uses the stable Node path supplied by the service launcher", () => {
    expect(resolveNodePath({ BJUT_NODE_PATH: "/opt/homebrew/bin/node" }, "/opt/homebrew/Cellar/node/26.7.0/bin/node"))
      .toBe("/opt/homebrew/bin/node");
  });

  it("preserves the current Wi-Fi name returned by the network process", async () => {
    const service = new CliNetworkService(async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ configured: true, state: "online", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" }),
      stderr: "",
    }));

    await expect(service.status()).resolves.toEqual({
      configured: true,
      state: "online",
      environment: "dorm",
      ssid: "bjut-sushe-5G-pFp4",
    });
  });
});

it("returns partial snapshots immediately and coalesces slow probes", async () => {
  let finish!: (result: { exitCode: number; stdout: string; stderr: string }) => void;
  let calls = 0;
  const status = { configured: true, state: "online" as const, environment: "campus" as const, ssid: "bjut_wifi" };
  const service = new CliNetworkService(async (_command, update) => {
    calls++;
    update?.({ ...status, state: "unknown" });
    return new Promise(resolve => { finish = resolve; });
  });
  expect(service.snapshot().checking).toBe(true);
  await Promise.resolve();
  expect(service.snapshot()).toMatchObject({ checking: true, ssid: "bjut_wifi" });
  expect(service.snapshot().checking).toBe(true);
  expect(calls).toBe(1);
  finish({ exitCode: 0, stdout: JSON.stringify(status), stderr: "" });
  await service.status();
  expect(service.snapshot()).toMatchObject({ checking: false, state: "online" });
});

it("manual refresh starts a fresh probe despite the cache TTL and coalesces concurrent refreshes", async () => {
  const value = { configured: true, state: "online", environment: "campus", ssid: "bjut_wifi" };
  let calls = 0;
  let finish!: (value: { exitCode: number; stdout: string; stderr: string }) => void;
  const service = new CliNetworkService(async () => {
    calls++;
    if (calls === 1) return { exitCode: 0, stdout: JSON.stringify(value), stderr: "" };
    return new Promise(resolve => { finish = resolve; });
  });
  await service.status();
  expect(service.snapshot().checking).toBe(false);
  expect(calls).toBe(1);
  expect(service.snapshot(true).checking).toBe(true);
  expect(service.snapshot(true).checking).toBe(true);
  await Promise.resolve();
  expect(calls).toBe(2);
  finish({ exitCode: 0, stdout: JSON.stringify({ ...value, state: "captive" }), stderr: "" });
  await service.status();
  expect(service.snapshot()).toMatchObject({ state: "captive", checking: false });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function output(value: unknown) { return { exitCode: 0, stdout: JSON.stringify(value), stderr: "" }; }
const captive: NetworkStatus = { configured: true, state: "captive", environment: "campus", ssid: "bjut_wifi", wifiConnected: true };
const online: NetworkStatus = { ...captive, state: "online" };
const loginSuccess = { success: true, state: "online", environment: "campus", message: "认证成功" };
const loginFailure = { success: false, state: "captive", environment: "campus", code: "request_failed", message: "网络暂不可用" };

function nativeEvents() {
  let change!: () => void;
  let error!: (error: Error) => void;
  let ready = () => {};
  const stop = vi.fn();
  const watch = vi.fn<NetworkWatch>((onChange, onError, onReady) => { change = onChange; error = onError; ready = onReady ?? (() => {}); return stop; });
  return { watch, stop, ready: () => ready(), change: () => change(), fail: () => error(new Error("watcher disconnected")) };
}

describe("event-driven network monitoring", () => {
  const services: CliNetworkService[] = [];
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
  afterEach(() => { for (const service of services.splice(0)) service.stopMonitoring(); vi.useRealTimers(); });
  function monitor(service: CliNetworkService) { services.push(service); service.startMonitoring(); return service; }

  it("checks once at startup, publishes partial and final status, and does not poll", async () => {
    const events = nativeEvents();
    const seen: NetworkStatus[] = [];
    const run = vi.fn(async (_command, update) => { update?.({ ...online, ssid: null }); return output(online); });
    const service = new CliNetworkService(run, { watch: events.watch });
    const unsubscribe = service.subscribe(value => seen.push(value));
    monitor(service);
    service.startMonitoring();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.watch).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(seen.some(value => value.checking && value.ssid === null)).toBe(true);
    expect(seen.at(-1)).toMatchObject({ state: "online", checking: false, authenticating: false });
    await vi.advanceTimersByTimeAsync(120_000);
    service.snapshot();
    expect(run).toHaveBeenCalledTimes(1);
    const count = seen.length;
    unsubscribe();
    events.change();
    await vi.advanceTimersByTimeAsync(250);
    expect(seen).toHaveLength(count);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("debounces event bursts and queues the latest check when a probe is in flight", async () => {
    const events = nativeEvents();
    const first = deferred<ReturnType<typeof output>>();
    const run = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(output({ ...online, ssid: "bjut-sushe-new", environment: "dorm" }));
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    events.change(); events.change();
    await vi.advanceTimersByTimeAsync(249);
    expect(run).toHaveBeenCalledTimes(1);
    events.change();
    await vi.advanceTimersByTimeAsync(250);
    expect(run).toHaveBeenCalledTimes(1);
    first.resolve(output(captive));
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.every(([command]) => command === "status")).toBe(true);
    expect(service.snapshot()).toMatchObject({ ssid: "bjut-sushe-new", checking: false });
  });

  it("starts current-network authentication from partial data without waiting for a slow probe and shares it with UI login", async () => {
    const events = nativeEvents();
    const slowStatus = deferred<ReturnType<typeof output>>();
    const authentication = deferred<ReturnType<typeof output>>();
    let statusCalls = 0;
    const run = vi.fn(async (command, update) => {
      if (command === "status") {
        if (++statusCalls === 1) { update?.(captive); return slowStatus.promise; }
        return output(online);
      }
      return authentication.promise;
    });
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls.map(([command]) => command)).toEqual(["status", "login-auto"]);
    expect(service.snapshot().authenticating).toBe(true);
    const manual = service.login();
    expect(service.login()).toBe(manual);
    expect(run).toHaveBeenCalledTimes(2);
    authentication.resolve(output(loginSuccess));
    await manual;
    expect(service.snapshot()).toMatchObject({ state: "online", authenticating: false });
    slowStatus.resolve(output({ ...captive, ssid: "stale-network" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot()).toMatchObject({ state: "online", ssid: "bjut_wifi", checking: false });
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
  });

  it.each([
    { ...captive, configured: false },
    { ...captive, wifiConnected: false },
    { ...captive, ssid: "Coffee Shop", environment: "unknown" as const },
    { ...captive, ssid: null, verification: "internet" as const },
    { ...captive, state: "unknown" as const },
  ])("does not authenticate an ineligible connection %#", async status => {
    const events = nativeEvents();
    const run = vi.fn(async () => output(status));
    monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls).toEqual([["status", expect.any(Function)]]);
  });

  it("allows a verified physical campus portal when the SSID is hidden", async () => {
    const events = nativeEvents();
    let authenticated = false;
    const run = vi.fn(async command => {
      if (command === "login-auto") { authenticated = true; return output(loginSuccess); }
      return output({ ...(authenticated ? online : captive), ssid: null, verification: "portal", portalUrl: "http://wlgn.bjut.edu.cn/" });
    });
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls.some(([command]) => command === "login-auto")).toBe(true);
    expect(service.snapshot()).toMatchObject({ state: "online", authenticating: false });
  });

  it("retries transient failures at most three times with a cooldown even without another native event", async () => {
    const events = nativeEvents();
    const run = vi.fn(async command => output(command === "status" ? captive : loginFailure));
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    const attempts = () => run.mock.calls.filter(([command]) => command === "login-auto").length;
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts()).toBe(1);
    expect(service.snapshot().lastLoginError).toBe("网络暂不可用");
    for (let i = 0; i < 5; i++) { events.change(); await vi.advanceTimersByTimeAsync(50); }
    expect(attempts()).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(attempts()).toBe(3);
    const checks = run.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(attempts()).toBe(3);
    expect(run).toHaveBeenCalledTimes(checks);
    events.change(); await vi.advanceTimersByTimeAsync(50);
    expect(attempts()).toBe(3);
  });

  it("cancels a retry when the current connection changes to an unrelated Wi-Fi", async () => {
    const events = nativeEvents();
    let status = captive;
    const run = vi.fn(async command => output(command === "status" ? status : loginFailure));
    monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    status = { ...captive, state: "online", ssid: "Coffee Shop", environment: "unknown" };
    events.change(); await vi.advanceTimersByTimeAsync(50);
    const checks = run.mock.calls.length;
    await vi.advanceTimersByTimeAsync(600_000);
    expect(run).toHaveBeenCalledTimes(checks);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
  });

  it("does not reauthenticate repeatedly from provisional captive partials on an already-online connection", async () => {
    const events = nativeEvents();
    const run = vi.fn(async (command, update) => {
      if (command === "status") {
        update?.({ ...captive, verification: "unknown" });
        return output({ ...online, verification: "portal" });
      }
      return output(loginSuccess);
    });
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
    expect(service.snapshot()).toMatchObject({ state: "online", authenticating: false });
    for (let i = 0; i < 3; i++) { events.change(); await vi.advanceTimersByTimeAsync(50); }
    await vi.advanceTimersByTimeAsync(300_000);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
    expect(service.snapshot()).toMatchObject({ state: "online", checking: false });
  });

  it.each(["credential_rejected", "setup_required", "account_suffix_mismatch", "unsupported_login_method", "login_failed"])("does not retry terminal %s until an explicit manual attempt", async (code) => {
    const events = nativeEvents();
    let authenticated = false;
    const run = vi.fn(async command => {
      if (command === "status") return output(authenticated ? online : captive);
      if (command === "login") { authenticated = true; return output(loginSuccess); }
      return output({ ...loginFailure, code, message: "需要检查账号设置" });
    });
    const service = monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(600_000);
    events.change(); await vi.advanceTimersByTimeAsync(250);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
    expect(service.snapshot().lastLoginError).toBe("需要检查账号设置");
    await service.login();
    await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot().lastLoginError).toBeUndefined();
    expect(service.snapshot().state).toBe("online");
  });

  it("retries after a real disconnect and reconnect without carrying over rejected credentials", async () => {
    const events = nativeEvents();
    let status = captive;
    const run = vi.fn(async command => output(command === "status" ? status : { ...loginFailure, code: "credential_rejected" }));
    monitor(new CliNetworkService(run, { watch: events.watch }));
    await vi.advanceTimersByTimeAsync(0);
    status = { ...captive, state: "unknown", wifiConnected: false, ssid: null };
    events.change(); await vi.advanceTimersByTimeAsync(250);
    status = captive;
    events.change(); await vi.advanceTimersByTimeAsync(250);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(2);
  });

  it("clears a rejected account's retry block when replacement credentials are saved", async () => {
    let replacement = false;
    let authenticated = false;
    const run = vi.fn(async command => {
      if (command === "status") return output(authenticated ? { ...online, verification: "portal" } : captive);
      if (replacement) { authenticated = true; return output(loginSuccess); }
      return output({ ...loginFailure, code: "credential_rejected", message: "旧账号被拒绝" });
    });
    const service = monitor(new CliNetworkService(run, { watch: nativeEvents().watch, onEvent: () => {} }));
    await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot().lastLoginError).toBe("旧账号被拒绝");
    replacement = true;
    service.credentialsChanged();
    expect(service.snapshot().lastLoginError).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(2);
    expect(service.snapshot()).toMatchObject({ state: "online", configured: true });
  });

  it("does not reapply an old in-flight rejection after credentials change", async () => {
    const firstLogin = deferred<ReturnType<typeof output>>();
    let attempts = 0;
    let authenticated = false;
    const run = vi.fn(async command => {
      if (command === "status") return output(authenticated ? { ...online, verification: "portal" } : captive);
      if (++attempts === 1) return firstLogin.promise;
      authenticated = true;
      return output(loginSuccess);
    });
    const seen: NetworkStatus[] = [];
    const service = monitor(new CliNetworkService(run, { watch: nativeEvents().watch, onEvent: () => {} }));
    service.subscribe(value => seen.push(value));
    await vi.advanceTimersByTimeAsync(0);
    service.credentialsChanged();
    firstLogin.resolve(output({ ...loginFailure, code: "credential_rejected", message: "旧账号被拒绝" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(2);
    expect(seen.every(value => value.lastLoginError !== "旧账号被拒绝")).toBe(true);
    expect(service.snapshot()).toMatchObject({ state: "online", configured: true });
  });

  it("publishes probe errors and recovers on the next network event", async () => {
    const events = nativeEvents();
    const seen: NetworkStatus[] = [];
    const run = vi.fn().mockRejectedValueOnce(new Error("probe unavailable")).mockResolvedValue(output(online));
    const service = new CliNetworkService(run, { watch: events.watch });
    service.subscribe(value => seen.push(value));
    monitor(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toMatchObject({ state: "unknown", checking: false, error: expect.stringContaining("probe unavailable") });
    events.change(); await vi.advanceTimersByTimeAsync(250);
    expect(seen.at(-1)?.error).toBeUndefined();
    expect(seen.at(-1)?.state).toBe("online");
  });

  it("restarts failed watchers with backoff and cancels queued work on shutdown", async () => {
    const events = nativeEvents();
    const run = vi.fn(async () => output(online));
    const service = monitor(new CliNetworkService(run, { watch: events.watch, watcherRestartMs: 1_000 }));
    await vi.advanceTimersByTimeAsync(0);
    events.fail();
    expect(service.snapshot().monitorError).toContain("watcher disconnected");
    await vi.advanceTimersByTimeAsync(999);
    expect(events.watch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.watch).toHaveBeenCalledTimes(2);
    events.fail();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(events.watch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(events.watch).toHaveBeenCalledTimes(3);
    events.change(); events.fail();
    service.stopMonitoring();
    const count = run.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(run).toHaveBeenCalledTimes(count);
    expect(events.watch).toHaveBeenCalledTimes(3);
  });
  it("clears a watcher failure as soon as a replacement watcher reports ready", async () => {
    const events = nativeEvents();
    const service = monitor(new CliNetworkService(async () => output(online), { watch: events.watch, watcherRestartMs: 100, onEvent: () => {} }));
    await vi.advanceTimersByTimeAsync(0);
    events.fail();
    expect(service.snapshot().monitorError).toBeDefined();
    await vi.advanceTimersByTimeAsync(100);
    events.ready();
    expect(service.snapshot().monitorError).toBeUndefined();
  });

  it("keeps a credential rejection blocked through a generic Internet-online result", async () => {
    const events = nativeEvents();
    let status = captive;
    const run = vi.fn(async command => output(command === "status" ? status : { ...loginFailure, code: "credential_rejected" }));
    monitor(new CliNetworkService(run, { watch: events.watch, onEvent: () => {} }));
    await vi.advanceTimersByTimeAsync(0);
    status = { configured: true, state: "online", environment: "unknown", ssid: null, verification: "internet" };
    events.change(); await vi.advanceTimersByTimeAsync(50);
    status = captive;
    events.change(); await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
  });

  it("keeps a same-connection credential rejection despite route events from pausing Clash", async () => {
    const events = nativeEvents();
    const authentication = deferred<ReturnType<typeof output>>();
    const run = vi.fn(async command => command === "status" ? output(captive) : authentication.promise);
    const service = monitor(new CliNetworkService(run, { watch: events.watch, onEvent: () => {} }));
    await vi.advanceTimersByTimeAsync(0);
    events.change(); await vi.advanceTimersByTimeAsync(50);
    authentication.resolve(output({ ...loginFailure, code: "credential_rejected", message: "密码被拒绝" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot().lastLoginError).toBe("密码被拒绝");
    await vi.advanceTimersByTimeAsync(600_000);
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
  });

  it("does not publish one connection's failed authentication as an error for a new connection", async () => {
    const events = nativeEvents();
    const authentication = deferred<ReturnType<typeof output>>();
    const seen: NetworkStatus[] = [];
    let status = captive;
    let attempts = 0;
    const run = vi.fn(async command => {
      if (command === "status") return output(status);
      if (++attempts === 1) return authentication.promise;
      status = { ...status, state: "online", verification: "portal" };
      return output({ ...loginSuccess, environment: "dorm" });
    });
    const service = new CliNetworkService(run, { watch: events.watch, onEvent: () => {} });
    service.subscribe(value => seen.push(value));
    monitor(service);
    await vi.advanceTimersByTimeAsync(0);
    status = { ...captive, environment: "dorm", ssid: "bjut-sushe-new" };
    events.change(); await vi.advanceTimersByTimeAsync(50);
    authentication.resolve(output({ ...loginFailure, code: "credential_rejected", message: "旧连接密码被拒绝" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(2);
    expect(seen.every(value => value.lastLoginError !== "旧连接密码被拒绝")).toBe(true);
    expect(service.snapshot()).toMatchObject({ state: "online", ssid: "bjut-sushe-new" });
  });

  it.each([
    { ...captive, state: "unknown" as const, environment: "dorm" as const, ssid: "bjut-sushe-new", portalUrl: "http://10.21.221.98/a79.htm" },
    { ...captive, state: "unknown" as const, environment: "unknown" as const, ssid: "Coffee Shop" },
    { ...captive, state: "unknown" as const, environment: "unknown" as const, ssid: null, wifiConnected: false },
  ])("clears the previous connection's error in the first identified new-connection partial %#", async next => {
    const events = nativeEvents();
    const portal = deferred<ReturnType<typeof output>>();
    const seen: NetworkStatus[] = [];
    let changing = false;
    const run = vi.fn(async (command, update) => {
      if (command !== "status") return output({ ...loginFailure, code: "credential_rejected", message: "旧连接密码被拒绝" });
      if (!changing) return output(captive);
      update?.(next);
      return portal.promise;
    });
    const service = new CliNetworkService(run, { watch: events.watch, onEvent: () => {} });
    service.subscribe(value => seen.push(value));
    monitor(service);
    await vi.advanceTimersByTimeAsync(0);
    expect(service.snapshot().lastLoginError).toBe("旧连接密码被拒绝");
    changing = true;
    events.change();
    await vi.advanceTimersByTimeAsync(50);
    expect(service.snapshot()).toMatchObject({ ssid: next.ssid, checking: true, state: "unknown" });
    expect(service.snapshot().lastLoginError).toBeUndefined();
    expect(seen.at(-1)?.lastLoginError).toBeUndefined();
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
    portal.resolve(output({ ...next, state: "online", verification: next.environment === "dorm" ? "portal" : "internet" }));
    await vi.advanceTimersByTimeAsync(0);
  });

  it.each([
    { ...captive, state: "unknown" as const, verification: "unknown" as const },
    { configured: true, state: "unknown" as const, environment: "unknown" as const, ssid: null },
  ])("preserves a credential failure lock through same-connection or unidentified partials %#", async partial => {
    const events = nativeEvents();
    const portal = deferred<ReturnType<typeof output>>();
    let checkingAgain = false;
    const run = vi.fn(async (command, update) => {
      if (command !== "status") return output({ ...loginFailure, code: "credential_rejected", message: "密码被拒绝" });
      if (!checkingAgain) return output(captive);
      update?.(partial);
      return portal.promise;
    });
    const service = monitor(new CliNetworkService(run, { watch: events.watch, onEvent: () => {} }));
    await vi.advanceTimersByTimeAsync(0);
    checkingAgain = true;
    events.change();
    await vi.advanceTimersByTimeAsync(50);
    expect(service.snapshot()).toMatchObject({ checking: true, state: "unknown", lastLoginError: "密码被拒绝" });
    portal.resolve(output(captive));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(service.snapshot().lastLoginError).toBe("密码被拒绝");
    expect(run.mock.calls.filter(([command]) => command === "login-auto")).toHaveLength(1);
  });

  it("records authentication triggers, results and duration without partial-data or credential logs", async () => {
    const events = nativeEvents();
    const log = vi.fn();
    let status = captive;
    const run = vi.fn(async (command, update) => {
      if (command === "status") { update?.(status); return output(status); }
      status = { ...online, verification: "portal" };
      return output(loginSuccess);
    });
    monitor(new CliNetworkService(run, { watch: events.watch, onEvent: log }));
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "check_started", trigger: "startup" }));
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "authentication_started", automatic: true }));
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ event: "authentication_finished", success: true, durationMs: expect.any(Number) }));
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/password|username|bjut_wifi/);
  });

});


describe("CLI authentication cleanup", () => {
  async function fixture(mode: "graceful" | "stubborn" | "failed" | "business-failure") {
    const directory = await mkdtemp(join(tmpdir(), "bjut-cli-lifecycle-"));
    const script = join(directory, "api.mjs");
    const trace = join(directory, "trace");
    await writeFile(script, `import { appendFileSync } from 'node:fs';
const trace = ${JSON.stringify(trace)};
const command = process.argv[2];
if (command === 'restore-recovery') {
  appendFileSync(trace, 'recovery\\n');
  process.stdout.write(JSON.stringify({ restored: true }));
} else if (${JSON.stringify(mode)} === 'business-failure') {
  process.stdout.write(JSON.stringify({ success: false, code: 'clash_restore_failed' }));
} else if (${JSON.stringify(mode)} === 'failed') {
  process.exitCode = 2;
} else {
  process.on('SIGTERM', () => {
    appendFileSync(trace, 'term\\n');
    if (${JSON.stringify(mode)} === 'graceful') setTimeout(() => {
      appendFileSync(trace, 'restored\\n');
      process.exit(0);
    }, 40);
  });
  appendFileSync(trace, 'ready\\n');
  setInterval(() => {}, 1000);
}
`);
    return { directory, script, trace };
  }

  it("waits for graceful SIGTERM cleanup and recovery confirmation before rejecting a timeout", async () => {
    const data = await fixture("graceful");
    try {
      // Allow a cold Node process to install its signal handler under parallel CI load.
      const run = createRunner(process.execPath, data.script, { loginMs: 2000, restoreGraceMs: 1000, restoreMs: 2000 });
      await expect(run("login-auto")).rejects.toThrow("网络操作超时");
      expect(await readFile(data.trace, "utf8")).toBe("ready\nterm\nrestored\nrecovery\n");
    } finally { await rm(data.directory, { recursive: true, force: true }); }
  });

  it("uses a separate recovery process after a hung child is killed", async () => {
    const data = await fixture("stubborn");
    try {
      const run = createRunner(process.execPath, data.script, { loginMs: 2000, restoreGraceMs: 100, restoreMs: 2000 });
      await expect(run("login")).rejects.toThrow("网络操作超时");
      expect(await readFile(data.trace, "utf8")).toBe("ready\nterm\nrecovery\n");
    } finally { await rm(data.directory, { recursive: true, force: true }); }
  });

  it("runs recovery after a nonzero authentication exit", async () => {
    const data = await fixture("failed");
    try {
      const run = createRunner(process.execPath, data.script);
      expect((await run("login-auto")).exitCode).toBe(2);
      expect(await readFile(data.trace, "utf8")).toBe("recovery\n");
    } finally { await rm(data.directory, { recursive: true, force: true }); }
  });
  it("checks recovery even when a restoration failure is reported as JSON with exit code zero", async () => {
    const data = await fixture("business-failure");
    try {
      const run = createRunner(process.execPath, data.script);
      const result = await run("login-auto");
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(result.stdout).code).toBe("clash_restore_failed");
      expect(await readFile(data.trace, "utf8")).toBe("recovery\n");
    } finally { await rm(data.directory, { recursive: true, force: true }); }
  });

});
