import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "../src/main.mjs";

function harness({ probe, probes, credentials = null, loginResult = { success: true }, campusOnline = true, ssid = null, ssids, wifiCandidate = null } = {}) {
  const messages = [];
  const logs = [];
  const calls = [];
  let probeIndex = 0;
  let ssidIndex = 0;
  let savedCredentials = credentials;
  let savedState = null;
  const options = {
    io: {
      log: (message, fields) => { messages.push(message); logs.push({ level: "info", message, fields }); },
      error: (message, fields) => { messages.push(message); logs.push({ level: "error", message, fields }); },
    },
    probeNetworkImpl: async () => probes?.[probeIndex++] ?? probe ?? { state: "online", probe: "fixture" },
    credentialStore: {
      get: async () => savedCredentials,
      set: async (value) => { savedCredentials = value; },
      delete: async () => { savedCredentials = null; },
    },
    promptCredentialsImpl: async () => ({ username: "student", password: "secret" }),
    campusAdapter: {
      status: async () => { calls.push({ adapter: "campus-status" }); return { online: campusOnline, transport: "physical_wifi" }; },
      login: async (value) => { calls.push({ adapter: "campus", value }); return loginResult; },
      logout: async () => ({ success: true }),
    },
    dormAdapter: {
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
    findPreferredWifiImpl: async () => wifiCandidate,
    connectWifiImpl: async (candidate) => { calls.push({ adapter: "wifi", value: candidate }); },
  };
  return { options, messages, logs, calls, credentials: () => savedCredentials, state: () => savedState };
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
  assert.equal(h.calls[0].adapter, "dorm");
  assert.equal(h.calls[0].value.credentials.password, "secret");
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
  assert.equal(h.calls[0].adapter, "campus");
  assert.equal(h.calls[0].value.portalUrl, "http://wlgn.bjut.edu.cn/");
});

test("authenticates bjut_wifi when TUN is online but the campus session is not", async () => {
  const h = harness({
    probe: { state: "online" },
    campusOnline: false,
    credentials: { username: "student", password: "secret" },
    ssid: "bjut_wifi",
  });

  assert.equal(await main(["login", "--non-interactive"], h.options), 0);
  assert.deepEqual(h.calls.map((call) => call.adapter), ["campus-status", "campus"]);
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
  assert.equal(h.calls[1].adapter, "dorm");
});
