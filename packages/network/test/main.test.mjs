import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "../src/main.mjs";

function harness({ probe, probes, credentials = null, loginResult = { success: true }, campusOnline = false, campusVerified = true, dormOnline = false, dormVerified = true, ssid = null, ssids, wifiCandidate = null } = {}) {
  const messages = [];
  const logs = [];
  const calls = [];
  const counts = { probes: 0, scans: 0 };
  let probeIndex = 0;
  let ssidIndex = 0;
  let savedCredentials = credentials;
  let savedState = null;
  const options = {
    io: {
      log: (message, fields) => { messages.push(message); logs.push({ level: "info", message, fields }); },
      error: (message, fields) => { messages.push(message); logs.push({ level: "error", message, fields }); },
    },
    probeNetworkImpl: async () => { counts.probes++; return probes?.[probeIndex++] ?? probe ?? { state: "online", probe: "fixture" }; },
    credentialStore: {
      get: async () => savedCredentials,
      set: async (value) => { savedCredentials = value; },
      delete: async () => { savedCredentials = null; },
    },
    promptCredentialsImpl: async () => ({ username: "student", password: "secret" }),
    campusAdapter: {
      status: async (value) => { calls.push({ adapter: "campus-status", value }); return { online: calls.some(call => call.adapter === "campus") ? campusVerified : campusOnline, transport: "physical_wifi" }; },
      login: async (value) => { calls.push({ adapter: "campus", value }); return loginResult; },
      logout: async () => ({ success: true }),
    },
    dormAdapter: {
      status: async (value) => { calls.push({ adapter: "dorm-status", value }); return { online: calls.some(call => call.adapter === "dorm") ? dormVerified : dormOnline }; },
      login: async (value) => { calls.push({ adapter: "dorm", value }); return { ...loginResult, context: { clientIp: "10.0.0.2" } }; },
      logout: async () => ({ success: true }),
    },
    stateStore: {
      save: async (value) => { savedState = value; },
      load: async () => savedState,
    },
    retryLoginImpl: async (operation) => operation(),
    agentManager: {
      installAgent: async () => { calls.push({ adapter: "agent-install" }); },
      uninstallAgent: async () => { calls.push({ adapter: "agent-uninstall" }); },
    },
    webServerStarter: async () => {
      calls.push({ adapter: "web" });
      return { url: "http://127.0.0.1:17321" };
    },
    readWifiSsidImpl: async () => ssids?.[ssidIndex++] ?? ssid,
    findPreferredWifiImpl: async () => { counts.scans++; return wifiCandidate; },
    connectWifiImpl: async (candidate) => { calls.push({ adapter: "wifi", value: candidate }); },
  };
  return { options, messages, logs, calls, counts, credentials: () => savedCredentials, state: () => savedState };
}

test("does nothing when Internet access already exists", async () => {
  const h = harness();
  assert.equal(await main(["login"], h.options), 0);
  assert.equal(h.calls.length, 0);
  assert.match(h.messages.join(" "), /已经联网/);
});

test("routes LaunchAgent install and uninstall commands", async () => {
  const h = harness();
  assert.equal(await main(["install-agent"], h.options), 0);
  assert.equal(await main(["uninstall-agent"], h.options), 0);
  assert.deepEqual(h.calls.map((call) => call.adapter), ["agent-install", "agent-uninstall"]);
});

test("starts the local web interface", async () => {
  const h = harness();
  assert.equal(await main(["web"], h.options), 0);
  assert.equal(h.calls[0].adapter, "web");
  assert.match(h.messages.join(" "), /127\.0\.0\.1:17321/);
});

test("interactive first login stores credentials and routes to dorm adapter", async () => {
  const h = harness({
    probe: { state: "captive", environment: "dorm", portalUrl: "http://10.0.0.1/a79.htm" },
  });
  assert.equal(await main(["login"], h.options), 0);
  assert.deepEqual(h.credentials(), { username: "student", password: "secret" });
  assert.deepEqual(h.calls.map(call => call.adapter), ["dorm-status", "dorm", "dorm-status"]);
  assert.equal(h.calls[1].value.credentials.password, "secret");
  assert.equal(h.state().environment, "dorm");
  assert.doesNotMatch(JSON.stringify(h.state()), /secret|student/);
});

test("background login stops when credentials are missing", async () => {
  const h = harness({
    probe: { state: "captive", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
  });
  assert.equal(await main(["login", "--non-interactive"], h.options), 2);
  assert.equal(h.calls.length, 0);
  assert.match(h.messages.join(" "), /setup/);
});

test("routes campus login without exposing credentials in output", async () => {
  const h = harness({
    probe: { state: "captive", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
    credentials: { username: "student", password: "secret" },
  });
  assert.equal(await main(["login"], h.options), 0);
  assert.equal(h.calls[0].adapter, "campus");
  assert.doesNotMatch(h.messages.join(" "), /student|secret/);
});

test("logs probe context and the authentication request failure reason", async () => {
  const h = harness({
    probe: {
      state: "captive",
      environment: "campus",
      portalUrl: "http://wlgn.bjut.edu.cn/drcom/login?DDDDD=student&upass=secret",
      failures: ["connectivity probe timeout"],
    },
    credentials: { username: "student", password: "secret" },
  });
  h.options.retryLoginImpl = async () => {
    throw new Error("Network request failed: timeout");
  };

  assert.equal(await main(["login", "--non-interactive"], h.options), 1);
  const probeLog = h.logs.find((entry) => entry.message === "网络探测完成");
  assert.deepEqual(probeLog?.fields, {
    phase: "initial",
    ssid: null,
    state: "captive",
    environment: "campus",
    portalUrl: "http://wlgn.bjut.edu.cn/drcom/login",
    failures: ["connectivity probe timeout"],
  });
  const failureLog = h.logs.find((entry) => entry.message === "校园网认证请求失败");
  assert.equal(failureLog?.level, "error");
  assert.equal(failureLog?.fields?.reason, "Network request failed: timeout");
  assert.doesNotMatch(JSON.stringify(h.logs), /student|secret|upass|DDDDD/);
});

test("does not log credentials echoed by the authentication server", async () => {
  const h = harness({
    probe: { state: "captive", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
    credentials: { username: "student", password: "secret" },
    loginResult: { success: false, message: "student secret" },
  });

  assert.equal(await main(["login", "--non-interactive"], h.options), 1);
  assert.doesNotMatch(JSON.stringify(h.logs), /student|secret/);
  assert.match(JSON.stringify(h.logs), /REDACTED/);
});

test("routes bjut_wifi to the wlgn campus portal when generic probes fail", async () => {
  const h = harness({
    probe: { state: "unknown", environment: "unknown" },
    credentials: { username: "student", password: "secret" },
    ssid: "bjut_wifi",
  });

  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.deepEqual(h.calls.map(call => call.adapter), ["campus-status", "campus", "campus-status"]);
  assert.equal(h.calls[1].value.portalUrl, "http://wlgn.bjut.edu.cn/");
  assert.deepEqual(h.counts, { probes: 0, scans: 0 });
});

test("authenticates bjut_wifi when TUN is online but the campus session is not", async () => {
  const h = harness({
    probe: { state: "online" },
    campusOnline: false,
    credentials: { username: "student", password: "secret" },
    ssid: "bjut_wifi",
  });

  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.deepEqual(h.calls.map((call) => call.adapter), ["campus-status", "campus", "campus-status"]);
  assert.match(JSON.stringify(h.logs), /校园网会话验证完成/);
});

test("connects the strongest visible BJUT Wi-Fi before authenticating", async () => {
  const candidate = {
    device: "en0",
    ssid: "bjut-sushe-5G-pFp4",
    environment: "dorm",
    signalDbm: -38,
  };
  const h = harness({
    probes: [
      { state: "unknown", environment: "unknown" },
      { state: "captive", environment: "dorm", portalUrl: "http://10.0.0.1/a79.htm" },
    ],
    credentials: { username: "student", password: "secret" },
    ssids: [null, candidate.ssid],
    wifiCandidate: candidate,
  });

  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.equal(h.calls[0].adapter, "wifi");
  assert.equal(h.calls[0].value.ssid, candidate.ssid);
  assert.deepEqual(h.calls.map(call => call.adapter), ["wifi", "dorm-status", "dorm", "dorm-status"]);
  assert.equal(h.counts.scans, 1);
});

test("checks a known dorm session without public probes or Wi-Fi scans, then verifies authentication", async () => {
  const h = harness({
    probe: { state: "online", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
    credentials: { username: "student", password: "secret" },
    ssid: "bjut-sushe-5G-test",
  });
  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.deepEqual(h.calls.map(call => call.adapter), ["dorm-status", "dorm", "dorm-status"]);
  assert.equal(new URL(h.calls[1].value.portalUrl).hostname, "10.21.221.98");
  assert.deepEqual(h.calls[2].value.context, { clientIp: "10.0.0.2" });
  assert.deepEqual(h.counts, { probes: 0, scans: 0 });
  assert.doesNotMatch(JSON.stringify(h.logs), /student|secret/);
});

test("does not report dorm success or save state when the portal session remains offline", async () => {
  const h = harness({ credentials: { username: "student", password: "secret" }, ssid: "bjut-sushe-5G-test", dormVerified: false });
  assert.equal(await main(["login", "--non-interactive"], h.options), 1);
  assert.equal(h.state(), null);
  assert.match(h.messages.join(" "), /联网复核未通过/);
  assert.doesNotMatch(h.messages.join(" "), /宿舍网认证成功/);
  assert.deepEqual(h.counts, { probes: 0, scans: 0 });
});

test("status and diagnostic commands require a dorm portal check even when public Internet is online", async () => {
  for (const command of ["status", "test"]) {
    const h = harness({ ssid: "bjut-sushe-5G-test" });
    assert.equal(await main([command], h.options), 0);
    assert.match(h.messages.join(" "), /等待认证，环境：宿舍网/);
    assert.doesNotMatch(h.messages.join(" "), /已经联网/);
    assert.deepEqual(h.calls.map(call => call.adapter), ["dorm-status"]);
    assert.deepEqual(h.counts, { probes: 0, scans: 0 });
  }
});

test("accepts an already verified dorm session without starting login", async () => {
  const h = harness({ ssid: "bjut-sushe-5G-test", dormOnline: true });
  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.deepEqual(h.calls.map(call => call.adapter), ["dorm-status"]);
  assert.equal(h.credentials(), null);
  assert.match(h.messages.join(" "), /无需重复认证/);
});

test("does not treat an unverified discovered dorm network as online", async () => {
  const h = harness({ probe: { state: "online", environment: "dorm", portalUrl: "http://10.21.221.98/a79.htm" } });
  assert.equal(await main(["login", "--non-interactive"], h.options), 2);
  assert.deepEqual(h.calls.map(call => call.adapter), ["dorm-status"]);
  assert.doesNotMatch(h.messages.join(" "), /已经联网/);
});

test("reports safe failure metadata when session verification rejects a sensitive URL", async () => {
  const h = harness({ ssid: "bjut-sushe-5G-test" });
  h.options.dormAdapter.status = async () => { throw Object.assign(new Error("http://10.21.221.98/?user_account=student&user_password=secret"), { code: "EPERM" }); };
  assert.equal(await main(["status"], h.options), 1);
  assert.match(JSON.stringify(h.logs), /EPERM/);
  assert.doesNotMatch(JSON.stringify(h.logs), /student|secret|user_password/);
});
