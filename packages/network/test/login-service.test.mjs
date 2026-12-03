import assert from "node:assert/strict";
import { test } from "node:test";

import { LoginService } from "../src/login-service.mjs";
import { DORM_PORTAL_URL } from "../src/portals.mjs";
import * as dorm from "../src/dorm.mjs";
import { dormPortalFixture } from "./fixtures/dorm-portal.mjs";

function harness({ network, networks, credentials = null, loginResult = { success: true }, campusOnline = true, dormOnline = false, ssid = null, ssids, wifiCandidate = null } = {}) {
  const calls = [];
  const counts = { probes: 0, scans: 0, preparations: 0, restorations: 0, passwordReads: 0 };
  let networkIndex = 0;
  let ssidIndex = 0;
  let storedCredentials = credentials;
  let storedState = null;
  const service = new LoginService({
    prepareCampusImpl: async () => { counts.preparations++; return { restore: async () => { counts.restorations++; } }; },
    probeNetworkImpl: async () => { counts.probes++; return networks?.[networkIndex++] ?? network ?? { state: "online" }; },
    credentialStore: {
      username: async () => storedCredentials?.username ?? null,
      get: async () => { counts.passwordReads++; return storedCredentials; },
      set: async (value) => { storedCredentials = value; },
    },
    campusAdapter: {
      status: async () => { calls.push({ adapter: "campus-status" }); return { online: calls.some(call => call.adapter === "campus") ? loginResult.success : campusOnline }; },
      login: async (input) => { calls.push({ adapter: "campus", input }); return loginResult; },
    },
    dormAdapter: {
      status: async (input) => {
        calls.push({ adapter: "dorm-status", input });
        return { online: calls.some(call => call.adapter === "dorm") ? loginResult.success : dormOnline, context: input.context };
      },
      login: async (input) => {
        calls.push({ adapter: "dorm", input });
        return { ...loginResult, context: { clientIp: "10.0.0.2" } };
      },
    },
    retryLoginImpl: async (operation) => operation(),
    stateStore: { save: async (value) => { storedState = value; } },
    readWifiSsidImpl: async () => ssids?.[ssidIndex++] ?? ssid,
    findPreferredWifiImpl: async () => { counts.scans++; return wifiCandidate; },
    connectWifiImpl: async (candidate) => { calls.push({ adapter: "wifi", input: candidate }); },
  });
  return {
    service,
    calls,
    counts,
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
  assert.deepEqual(result, { configured: true, state: "captive", environment: "dorm", ssid: "bjut-sushe-5G-pFp4", portalUrl: DORM_PORTAL_URL, verification: "portal" });
  assert.doesNotMatch(JSON.stringify(result), /student|secret/);
  assert.equal(h.counts.passwordReads, 0);
});

test("recognizes an authenticated dormitory Wi-Fi through its portal", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut-sushe-5G-pFp4", dormOnline: true });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "online",
    environment: "dorm",
    ssid: "bjut-sushe-5G-pFp4",
    portalUrl: DORM_PORTAL_URL, verification: "portal",
  });
  assert.equal(h.counts.probes, 0);
});

test("recognizes bjut_wifi as the campus network after Internet access is available", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut_wifi" });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "online",
    environment: "campus",
    ssid: "bjut_wifi",
    portalUrl: "http://wlgn.bjut.edu.cn/", verification: "portal",
  });
});

test("uses the known campus portal when generic captive probes cannot identify bjut_wifi", async () => {
  const h = harness({ network: { state: "unknown", environment: "unknown" }, ssid: "bjut_wifi", campusOnline: false });

  assert.deepEqual(await h.service.status(), {
    configured: false,
    state: "captive",
    environment: "campus",
    ssid: "bjut_wifi",
    portalUrl: "http://wlgn.bjut.edu.cn/", verification: "portal",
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
  assert.deepEqual(h.calls.map((call) => call.adapter), ["campus-status", "campus", "campus-status"]);
  assert.equal(h.counts.probes, 0);
  assert.equal(h.counts.preparations, 0);
  assert.equal(h.calls.find(call => call.adapter === 'campus').input.directOnly, true);
});

test('automatic login never scans or switches away from the currently connected network', async () => {
  for (const state of ['online', 'unknown']) {
    const h = harness({ network: { state }, ssid: 'Hotspot', wifiCandidate: { device: 'en0', ssid: 'bjut_wifi' } });
    await h.service.login({ automatic: true });
    assert.equal(h.counts.scans, 0);
    assert.equal(h.counts.preparations, 0);
    assert.equal(h.calls.some(call => call.adapter === 'wifi'), false);
  }
});

test('permissions, invalid portal responses and rejected credentials never trigger Clash preparation', async () => {
  for (const code of ['EPERM', 'EACCES', 'protocol', 'credential']) {
    const h = harness({ ssid: 'bjut_wifi', campusOnline: false, credentials: { username: 'student', password: 'secret' } });
    h.service.campusAdapter.login = async () => {
      if (code === 'credential') return { success: false, credentialRejected: true };
      if (code === 'protocol') throw new Error('Invalid JSONP response');
      throw Object.assign(new Error('student secret'), { code });
    };
    const result = await h.service.login({ automatic: true });
    assert.equal(result.success, false);
    assert.equal(result.code, code === 'credential' ? 'credential_rejected' : code === 'protocol' ? 'request_failed' : 'permission_denied');
    assert.equal(h.counts.preparations, 0);
    assert.doesNotMatch(JSON.stringify(result), /student|secret/);
  }
});

test('does not hide permissions denied during the initial campus status check', async () => {
  const h = harness({ ssid: 'bjut_wifi', credentials: { username: 'student', password: 'secret' } });
  h.service.campusAdapter.status = async () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
  const result = await h.service.login({ automatic: true });
  assert.equal(result.code, 'permission_denied');
  assert.equal(result.environment, 'campus');
  assert.equal(h.counts.preparations, 0);
  assert.equal(h.calls.some(call => call.adapter === 'campus'), false);
});

test('reports a failed preparation rollback as a Clash restoration failure', async () => {
  const h = harness({ ssid: 'bjut_wifi', campusOnline: false, credentials: { username: 'student', password: 'secret' } });
  h.service.campusAdapter.login = async () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); };
  h.service.prepareCampus = async () => { throw Object.assign(new Error('rollback failed'), { code: 'CLASH_RESTORE_FAILED' }); };
  const result = await h.service.login({ automatic: true });
  assert.equal(result.success, false);
  assert.equal(result.code, 'clash_restore_failed');
});

test('keeps a distinct campus portal on its existing route instead of forcing wlgn', async () => {
  const h = harness({ network: { state: 'captive', environment: 'campus', portalUrl: 'http://campus.example.edu/' }, credentials: { username: 'student', password: 'secret' } });
  await h.service.login();
  const input = h.calls.find(call => call.adapter === 'campus').input;
  assert.equal(input.portalUrl, 'http://campus.example.edu/');
  assert.equal(input.directOnly, false);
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
  assert.deepEqual(h.calls.map(call => call.adapter), ['dorm-status', 'dorm', 'dorm-status']);
  assert.equal(h.calls[1].input.credentials.password, "secret");
  assert.deepEqual(h.calls[2].input.context, { clientIp: '10.0.0.2' });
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
  assert.deepEqual(h.calls.map((call) => call.adapter), ["wifi", "dorm-status", "dorm", "dorm-status"]);
  assert.equal(h.calls[2].input.portalUrl, DORM_PORTAL_URL);
});

test("status verifies campus authentication even when the Internet probe is online", async () => {
  const h = harness({ network: { state: "online" }, ssid: "bjut_wifi", campusOnline: false });
  assert.equal((await h.service.status()).state, "captive");
});

test("publishes available fields before a slow portal check and does not read the password", async () => {
  let finish;
  const updates = [];
  const service = new LoginService({
    probeNetworkImpl: () => { throw new Error('known Wi-Fi must not use public probes'); },
    campusAdapter: { status: () => new Promise(resolve => { finish = resolve; }) },
    readWifiSsidImpl: async () => 'bjut_wifi',
    credentialStore: { username: async () => 'student', get: () => { throw new Error('must not read password'); } },
  });
  const pending = service.status(value => updates.push(value));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).ssid, 'bjut_wifi');
  assert.equal(updates.at(-1).configured, true);
  assert.equal(updates.at(-1).state, 'unknown');
  finish({ online: true });
  await pending;
});

test("does not save a successful session when post-login verification fails", async () => {
  const h = harness({ network: { state: 'captive', environment: 'campus' }, credentials: { username: 'student', password: 'secret' } });
  h.service.campusAdapter.status = async () => ({ online: false });
  assert.equal((await h.service.login()).code, 'verification_failed');
  assert.equal(h.state(), null);
});

test("explicit connection switches from an online hotspot and authenticates campus without another external probe", async () => {
  const h = harness({ network: {state:'online'}, campusOnline: false, ssids: ['Hotspot','bjut_wifi'], wifiCandidate: {device:'en0',ssid:'bjut_wifi',environment:'campus'}, credentials: {username:'student',password:'secret'} });
  const result = await h.service.login({prepare:true});
  assert.equal(h.counts.preparations, 0);
  assert.equal(h.counts.probes, 1);
  assert.equal(result.success, true);
  assert.equal(result.environment, 'campus');
  assert.equal(h.calls[0].adapter, 'wifi');
});

test('restores Clash after fallback login success, rejection, verification failure and exception', async () => {
  for (const outcome of ['success', 'rejected', 'verification', 'throws']) {
    const h = harness({ ssid: 'bjut_wifi', campusOnline: false, credentials: { username: 'student', password: 'secret' } });
    let attempts = 0;
    h.service.campusAdapter.login = async () => {
      attempts++;
      if (attempts === 1 || outcome === 'throws') throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
      return { success: outcome !== 'rejected', credentialRejected: outcome === 'rejected' };
    };
    h.service.campusAdapter.status = async () => ({ online: attempts >= 2 && outcome === 'success' });
    const result = await h.service.login({ automatic: true });
    assert.equal(result.success, outcome === 'success');
    assert.equal(h.counts.preparations, 1);
    assert.equal(h.counts.restorations, 1);
  }
});
test('does not report success if restoring Clash fails', async () => {
  const h=harness({ ssid: 'bjut_wifi', campusOnline: false, credentials: { username: 'student', password: 'secret' } });
  const login = h.service.campusAdapter.login;
  let attempted = false;
  h.service.campusAdapter.login = async input => {
    if (!attempted) { attempted = true; throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); }
    return login(input);
  };
  h.service.prepareCampus=async()=>({restore:async()=>{throw new Error('restore failed');}});
  const result = await h.service.login({prepare:true});
  assert.equal(result.success, false);
  assert.equal(result.code, 'clash_restore_failed');
});


test('verified physical online session avoids a login, external probes and Clash changes', async () => {
  const h=harness({ ssid: 'bjut_wifi' });
  assert.equal((await h.service.login({prepare:true})).success,true);
  assert.equal(h.counts.probes, 0);
  assert.equal(h.counts.preparations, 0);
  assert.equal(h.calls.some(call => call.adapter === 'campus'), false);
});


test('late restricted SSID does not overwrite an already identified portal', async () => {
  const updates=[];
  let finish;
  const service=new LoginService({
    probeNetworkImpl:async()=>({state:'online',environment:'campus',portalUrl:'http://wlgn.bjut.edu.cn/',detection:'physical_portal'}),
    credentialStore:{username:async()=>null},
    readWifiInfoImpl:()=>new Promise(resolve=>{finish=resolve;}),
  });
  const pending=service.status(value=>updates.push(value));
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(updates.every(value => value.environment === 'unknown'));
  finish({ssid:null,ssidStatus:'restricted',connected:true});
  const result=await pending;
  assert.equal(updates.at(-1).environment,'campus');
  assert.equal(result.ssid,null);
  assert.equal(result.ssidStatus,'restricted');
  assert.equal(result.wifiConnected,true);
  assert.equal(result.verification,'portal');
});

test('known dorm checks RADIUS without waiting for public probes or trusting a reachable campus portal', async () => {
  const h = harness({
    ssid: 'bjut-sushe-5G-room', dormOnline: false,
    network: { state: 'online', environment: 'campus', portalUrl: 'http://wlgn.bjut.edu.cn/', detection: 'physical_portal' },
  });
  const result = await h.service.status();
  assert.equal(result.environment, 'dorm');
  assert.equal(result.state, 'captive');
  assert.equal(result.portalUrl, DORM_PORTAL_URL);
  assert.equal(result.verification, 'portal');
  assert.equal(h.counts.probes, 0);
  assert.deepEqual(h.calls.map(call => call.adapter), ['dorm-status']);
});

test('a delayed dorm SSID cannot expose a campus result and trigger the wrong login', async () => {
  const h = harness({ dormOnline: true, credentials: { username: 'student', password: 'secret' } });
  let finishWifi;
  h.service.readWifiInfo = () => new Promise(resolve => { finishWifi = resolve; });
  h.service.probeNetwork = () => { throw new Error('must not discover a different gateway'); };
  const updates = [];
  const pending = h.service.status(value => updates.push(value));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(updates.every(value => value.environment === 'unknown' && value.state === 'unknown'));
  finishWifi({ ssid: 'bjut-sushe-5G-room' });
  assert.equal((await pending).state, 'online');
  assert.ok(updates.every(value => value.environment !== 'campus' && value.state !== 'captive'));
});

test('repeated verified online dorm checks never publish provisional captive state', async () => {
  const h = harness({ ssid: 'bjut-sushe-room', dormOnline: true, credentials: { username: 'student', password: 'secret' } });
  const updates = [];
  for (let index = 0; index < 3; index++) await h.service.status(value => updates.push(value));
  assert.equal(updates.some(value => value.state === 'captive'), false);
  assert.equal(h.counts.passwordReads, 0);
});

test('known portal status invites fallback only after a completed transport failure', async () => {
  for (const ssid of ['bjut_wifi', 'bjut-sushe-room']) {
    const h = harness({ ssid });
    const adapter = ssid === 'bjut_wifi' ? h.service.campusAdapter : h.service.dormAdapter;
    let finish;
    adapter.status = () => new Promise((resolve, reject) => { finish = reject; });
    const updates = [];
    const pending = h.service.status(value => updates.push(value));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(updates.some(value => value.state === 'captive'), false);
    finish(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    const result = await pending;
    assert.equal(result.state, 'captive');
    assert.equal(result.verification, 'unknown');
  }
});

test('permission, changed-network and malformed dorm status errors never become confirmed captive states', async () => {
  for (const code of ['EACCES', 'EPERM', 'NETWORK_CHANGED', 'protocol']) {
    const h = harness({ ssid: 'bjut-sushe-room' });
    const failure = Object.assign(new Error('invalid status'), { code });
    h.service.dormAdapter.status = async () => { throw failure; };
    const updates = [];
    await assert.rejects(h.service.status(value => updates.push(value)), error => error === failure);
    assert.equal(updates.some(value => value.state === 'captive' || value.verification === 'portal'), false);
    const result = await h.service.login({ automatic: true });
    assert.equal(result.success, false);
    assert.equal(result.code, ['EACCES', 'EPERM'].includes(code) ? 'permission_denied' : 'request_failed');
    assert.equal(h.counts.preparations, 0);
    assert.equal(h.counts.passwordReads, 0);
  }
});

test('already authenticated dorm skips passwords, login, scans, probes and Clash changes', async () => {
  const h = harness({ ssid: 'bjut-sushe-room', dormOnline: true });
  const result = await h.service.login({ automatic: true });
  assert.equal(result.success, true);
  assert.equal(result.environment, 'dorm');
  assert.deepEqual(h.calls.map(call => call.adapter), ['dorm-status']);
  for (const count of Object.values(h.counts)) assert.equal(count, 0);
});

test('offline dorm authenticates the current connection and verifies the returned context', async () => {
  const h = harness({
    ssid: 'bjut-sushe-room', network: { state: 'online' },
    credentials: { username: 'student', password: 'secret' },
  });
  const result = await h.service.login({ automatic: true });
  assert.equal(result.success, true);
  assert.deepEqual(h.calls.map(call => call.adapter), ['dorm-status', 'dorm', 'dorm-status']);
  assert.equal(h.calls[1].input.portalUrl, DORM_PORTAL_URL);
  assert.deepEqual(h.calls[2].input, { portalUrl: DORM_PORTAL_URL, context: { clientIp: '10.0.0.2' } });
  assert.deepEqual(h.state(), { environment: 'dorm', context: { clientIp: '10.0.0.2' } });
  assert.equal(h.counts.probes, 0);
  assert.equal(h.counts.scans, 0);
  assert.equal(h.counts.passwordReads, 1);
});

test('an accepted dorm login needs a valid online RADIUS response even when public probes would pass', async () => {
  for (const outcome of ['offline', 'invalid', 'throws']) {
    const h = harness({ ssid: 'bjut-sushe-room', network: { state: 'online' }, credentials: { username: 'student', password: 'secret' } });
    let checks = 0;
    h.service.dormAdapter.status = async () => {
      if (++checks === 1 || outcome === 'offline') return { online: false };
      if (outcome === 'invalid') return { online: 'yes' };
      throw Object.assign(new Error('lost connection'), { code: 'NETWORK_CHANGED' });
    };
    const result = await h.service.login({ automatic: true });
    assert.equal(result.code, 'verification_failed');
    assert.equal(h.state(), null);
    assert.equal(h.counts.probes, 0);
  }
});

test('unknown SSID retains dorm discovery but still verifies the detected portal', async () => {
  const portalUrl = 'http://10.0.0.1/a79.htm?userip=10.0.0.2';
  const h = harness({ network: { state: 'online', environment: 'dorm', portalUrl }, dormOnline: false });
  const result = await h.service.status();
  assert.equal(result.state, 'captive');
  assert.equal(result.verification, 'portal');
  assert.equal(result.portalUrl, 'http://10.0.0.1/a79.htm');
  assert.equal(h.calls[0].input.portalUrl, portalUrl);
  assert.equal(h.counts.probes, 1);
});

test('public status strips portal credentials, query and hash while internal adapter retains its context', async () => {
  const portalUrl = 'http://student:secret@10.0.0.1/a79.htm?password=secret&ip=10.0.0.2#student';
  const h = harness({ network: { state: 'captive', environment: 'dorm', portalUrl } });
  const updates = [];
  const result = await h.service.status(value => updates.push(value));
  assert.equal(result.portalUrl, 'http://10.0.0.1/a79.htm');
  assert.doesNotMatch(JSON.stringify([result, ...updates]), /student|secret|password|10\.0\.0\.2/);
  assert.equal(h.calls[0].input.portalUrl, portalUrl);
});

test('dorm rejects credentials and unsupported portal settings without pausing Clash or exposing adapter messages', async () => {
  for (const code of ['credential_rejected', 'account_suffix_mismatch', 'unsupported_login_method']) {
    const h = harness({
      ssid: 'bjut-sushe-room', credentials: { username: 'student', password: 'secret' },
      loginResult: { success: false, credentialRejected: code === 'credential_rejected', code, message: 'student secret' },
    });
    const result = await h.service.login({ automatic: true });
    assert.equal(result.code, code);
    assert.equal(h.counts.preparations, 0);
    assert.equal(h.calls.filter(call => call.adapter === 'dorm').length, 1);
    assert.doesNotMatch(JSON.stringify(result), /student|secret/);
    if (code === 'account_suffix_mismatch') assert.match(result.message, /后缀/);
    if (code === 'unsupported_login_method') assert.match(result.message, /不支持/);
  }
});

test('dorm transport fallback always restores Clash and cannot replace RADIUS verification with Internet access', async () => {
  for (const outcome of ['success', 'rejected', 'verification', 'throws']) {
    const h = harness({ ssid: 'bjut-sushe-room', network: { state: 'online' }, credentials: { username: 'student', password: 'secret' } });
    let attempts = 0;
    const context = { clientIp: '10.0.0.2' };
    h.service.dormAdapter.login = async () => {
      attempts++;
      if (attempts === 1 || outcome === 'throws') throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
      return { success: outcome !== 'rejected', credentialRejected: outcome === 'rejected', context };
    };
    h.service.dormAdapter.status = async input => {
      if (attempts >= 2) assert.equal(input.context, context);
      return { online: attempts >= 2 && outcome === 'success', context };
    };
    const result = await h.service.login({ automatic: true });
    assert.equal(result.success, outcome === 'success');
    assert.equal(h.counts.preparations, 1);
    assert.equal(h.counts.restorations, 1);
    assert.equal(h.counts.probes, 0);
  }
});

test('service and real dorm adapter verify accepted and already-online responses through RADIUS', async () => {
  for (const loginResult of [{ result: 1 }, { result: 0, ret_code: 2 }]) for (const postLoginOnline of [true, false]) {
    const statusResult = { result: 0 };
    const fixture = dormPortalFixture({ statusResult, loginResult });
    const h = harness({ ssid: 'bjut-sushe-fixture', credentials: { username: 'fixture-student', password: 'fixture-secret' } });
    const fetchImpl = async (url, init) => {
      const response = await fixture.fetchImpl(url, init);
      if (new URL(url).pathname === '/eportal/portal/login') statusResult.result = postLoginOnline ? 1 : 0;
      return response;
    };
    h.service.dormAdapter = {
      status: options => dorm.status({ ...options, fetchImpl, random: () => 1234 }),
      login: options => dorm.login({ ...options, fetchImpl, random: () => 1234 }),
    };
    h.service.probeNetwork = () => { throw new Error('must not use Internet probes'); };
    const result = await h.service.login({ automatic: true });
    assert.equal(result.success, postLoginOnline);
    assert.equal(h.counts.passwordReads, 1);
    assert.equal(h.counts.scans, 0);
    assert.equal(h.counts.preparations, 0);
    const logins = fixture.requests.filter(request => request.path === '/eportal/portal/login');
    const checks = fixture.requests.filter(request => request.path === '/eportal/portal/online_list');
    assert.equal(logins.length, 1);
    assert.equal(logins[0].params.user_account, 'fixture-student@campus');
    assert.equal(logins[0].params.user_password, 'fixture-secret');
    assert.equal(checks.length, 2);
    assert.equal(checks[1].params.wlan_user_ip, '3221226007');
    assert.equal(checks[1].params.user_account, '');
    assert.equal(checks[1].params.user_password, '');
    assert.ok(fixture.requests.every(request => new URL(request.url).hostname === '10.21.221.98'));
    // Initial check and login bootstrap once each; final check reuses login context.
    assert.equal(fixture.requests.filter(request => request.path === '/a79.htm').length, 2);
    assert.doesNotMatch(JSON.stringify([result, h.state()]), /fixture-student|fixture-secret/);
    if (postLoginOnline) assert.equal(h.state().context.clientIp, '192.0.2.23');
    else {
      assert.equal(result.code, 'verification_failed');
      assert.equal(h.state(), null);
    }
  }
});

test('busy and timeout diagnoses remain safe and do not trigger Clash preparation', async () => {
  for (const code of ['portal_busy', 'portal_timeout']) {
    const h = harness({ ssid: 'bjut-sushe-fixture', credentials: { username: 'student', password: 'secret' }, loginResult: { success: false, code, message: 'student secret' } });
    const result = await h.service.login({ automatic: true });
    assert.equal(result.code, code);
    assert.equal(result.success, false);
    assert.equal(h.counts.preparations, 0);
    assert.doesNotMatch(result.message, /student|secret|密码错误/);
  }
});
