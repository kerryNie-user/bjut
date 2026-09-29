import assert from "node:assert/strict";
import { test } from "node:test";

import { LoginService } from "../src/login-service.mjs";

function harness({ network, networks, credentials = null, loginResult = { success: true }, campusOnline = true, ssid = null, ssids, wifiCandidate = null } = {}) {
  const calls = [];
  let networkIndex = 0;
  let ssidIndex = 0;
  let storedCredentials = credentials;
  let storedState = null;
  const service = new LoginService({
    probeNetworkImpl: async () => networks?.[networkIndex++] ?? network ?? { state: "online" },
    credentialStore: {
      get: async () => storedCredentials,
      set: async (value) => { storedCredentials = value; },
    },
    campusAdapter: {
      status: async () => { calls.push({ adapter: "campus-status" }); return { online: campusOnline }; },
      login: async (input) => { calls.push({ adapter: "campus", input }); return loginResult; },
    },
    dormAdapter: {
      login: async (input) => {
        calls.push({ adapter: "dorm", input });
        return { ...loginResult, context: { clientIp: "10.0.0.2" } };
      },
    },
    retryLoginImpl: async (operation) => operation(),
    stateStore: { save: async (value) => { storedState = value; } },
    readWifiSsidImpl: async () => ssids?.[ssidIndex++] ?? ssid,
    findPreferredWifiImpl: async () => wifiCandidate,
    connectWifiImpl: async (candidate) => { calls.push({ adapter: "wifi", input: candidate }); },
  });
  return {
    service,
    calls,
    credentials: () => storedCredentials,
    state: () => storedState,
  };
}

test("reports configuration and network state without returning credentials", async () => {
  const h = harness({
    network: { state: "captive", environment: "dorm", portalUrl: "http://10.0.0.1/" },
    credentials: { username: "student", password: "secret" },
    ssid: "bjut-sushe-5G-pFp4",
  });
  const result = await h.service.status();
  assert.deepEqual(result, { configured: true, state: "captive", environment: "dorm", ssid: "bjut-sushe-5G-pFp4" });
  assert.doesNotMatch(JSON.stringify(result), /student|secret/);
});

test("recognizes a dormitory Wi-Fi from its SSID after Internet access is available", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut-sushe-5G-pFp4" });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "online",
    environment: "dorm",
    ssid: "bjut-sushe-5G-pFp4",
  });
});

test("recognizes bjut_wifi as the campus network after Internet access is available", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut_wifi" });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "online",
    environment: "campus",
    ssid: "bjut_wifi",
  });
});

test("uses the known campus portal when generic captive probes cannot identify bjut_wifi", async () => {
  const h = harness({ network: { state: "unknown", environment: "unknown" }, ssid: "bjut_wifi" });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "captive",
    environment: "campus",
    ssid: "bjut_wifi",
  });
});

test("saves credentials and never returns their values", async () => {
  const h = harness();
  const result = await h.service.saveCredentials({ username: "student", password: "secret" });
  assert.deepEqual(result, { configured: true });
  assert.deepEqual(h.credentials(), { username: "student", password: "secret" });
  assert.doesNotMatch(JSON.stringify(result), /student|secret/);
});

test("does not authenticate when Internet access already exists", async () => {
  const h = harness({ credentials: { username: "student", password: "secret" } });
  assert.deepEqual(await h.service.login(), {
    success: true,
    state: "online",
    environment: "unknown",
    message: "已经联网，无需重复认证。",
  });
  assert.equal(h.calls.length, 0);
});

test("authenticates when TUN is online but the bjut_wifi session is offline", async () => {
  const h = harness({
    network: { state: "online" },
    campusOnline: false,
    credentials: { username: "student", password: "secret" },
    ssid: "bjut_wifi",
  });

  const result = await h.service.login();

  assert.equal(result.success, true);
  assert.deepEqual(h.calls.map((call) => call.adapter), ["campus-status", "campus"]);
});

test("requires setup when credentials are missing", async () => {
  const h = harness({
    network: { state: "captive", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
  });
  const result = await h.service.login();
  assert.equal(result.success, false);
  assert.equal(result.code, "setup_required");
  assert.equal(h.calls.length, 0);
});

test("routes dorm login and stores only non-secret state", async () => {
  const h = harness({
    network: { state: "captive", environment: "dorm", portalUrl: "http://10.0.0.1/" },
    credentials: { username: "student", password: "secret" },
  });
  const result = await h.service.login();
  assert.equal(result.success, true);
  assert.equal(result.environment, "dorm");
  assert.equal(h.calls[0].adapter, "dorm");
  assert.equal(h.calls[0].input.credentials.password, "secret");
  assert.doesNotMatch(JSON.stringify(result), /student|secret/);
  assert.doesNotMatch(JSON.stringify(h.state()), /student|secret/);
});

test("returns a sanitized credential rejection", async () => {
  const h = harness({
    network: { state: "captive", environment: "campus", portalUrl: "http://wlgn.bjut.edu.cn/" },
    credentials: { username: "student", password: "secret" },
    loginResult: { success: false, credentialRejected: true, message: "student secret" },
  });
  const result = await h.service.login();
  assert.deepEqual(result, {
    success: false,
    state: "captive",
    environment: "campus",
    code: "credential_rejected",
    message: "账号或密码错误。",
  });
});

test("connects the strongest visible BJUT Wi-Fi before web-triggered authentication", async () => {
  const candidate = {
    device: "en0",
    ssid: "bjut-sushe-5G-pFp4",
    environment: "dorm",
    signalDbm: -38,
  };
  const h = harness({
    networks: [
      { state: "unknown", environment: "unknown" },
      { state: "captive", environment: "dorm", portalUrl: "http://10.0.0.1/a79.htm" },
    ],
    credentials: { username: "student", password: "secret" },
    ssids: [null, candidate.ssid],
    wifiCandidate: candidate,
  });

  const result = await h.service.login();

  assert.equal(result.success, true);
  assert.deepEqual(h.calls.map((call) => call.adapter), ["wifi", "dorm"]);
  assert.equal(h.calls[1].input.portalUrl, "http://10.0.0.1/a79.htm");
});

test("status verifies campus authentication even when the Internet probe is online", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut_wifi", campusOnline: false });
  assert.equal((await h.service.status()).state, "captive");
});
