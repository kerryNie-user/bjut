import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "../src/main.mjs";

function harness({ probe, probes, credentials = null, loginResult = { success: true }, ssid = null, ssids, wifiCandidate = null } = {}) {
  const messages = [];
  const calls = [];
  let probeIndex = 0;
  let ssidIndex = 0;
  let savedCredentials = credentials;
  let savedState = null;
  const options = {
    io: { log: (message) => messages.push(message), error: (message) => messages.push(message) },
    probeNetworkImpl: async () => probes?.[probeIndex++] ?? probe ?? { state: "online", probe: "fixture" },
    credentialStore: {
      get: async () => savedCredentials,
      set: async (value) => { savedCredentials = value; },
      delete: async () => { savedCredentials = null; },
    },
    promptCredentialsImpl: async () => ({ username: "student", password: "secret" }),
    campusAdapter: {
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
  return { options, messages, calls, credentials: () => savedCredentials, state: () => savedState };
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
