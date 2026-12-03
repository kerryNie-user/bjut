import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as dorm from '../src/dorm.mjs';
import { DORM_PORTAL_URL } from '../src/portals.mjs';
import { DORM_LANDING, dormPortalFixture } from './fixtures/dorm-portal.mjs';

const credentials = { username: 'student', password: 'fixture-secret' };
const portalUrl = 'http://dorm.test/a79.htm';
const options = h => ({ portalUrl, fetchImpl: h.fetchImpl, random: () => 1234 });

test('uses the verified default dorm portal and the runtime suffix rather than legacy carrier metadata', async () => {
  const h = dormPortalFixture();
  const result = await dorm.login({ credentials, fetchImpl: h.fetchImpl });
  assert.equal(new URL(h.requests[0].url).origin + new URL(h.requests[0].url).pathname, DORM_PORTAL_URL);
  assert.equal(result.success, true);
  assert.equal(result.context.suffix, '@campus');
  assert.equal(result.context.accountPrefix, 0);
  assert.equal(result.context.checkOnlineMethod, 1);
  const config = h.requests.find(request => request.path.endsWith('/page/loadConfig'));
  assert.equal(Buffer.from(config.params.wlan_user_ip, 'base64').toString(), '192.0.2.23');
  const login = h.requests.find(request => request.path.endsWith('/portal/login'));
  assert.equal(login.params.user_account, 'student@campus');
  assert.equal(login.params.user_password, 'fixture-secret');
  assert.equal(login.params.wlan_user_ip, '192.0.2.23');
  assert.equal(login.params.login_method, '1');
  assert.equal(login.params.jsVersion, '4.2.1');
  assert.equal(login.port, '801');
  assert.equal(h.requests.some(request => request.path.endsWith('online_list')), false);
  assert.doesNotMatch(JSON.stringify(result.context), /student|fixture-secret/);
});

test('keeps one matching account suffix and refuses a different explicit suffix without submitting credentials', async () => {
  for (const [username, permitted] of [['student@campus', true], ['student@dx', false], ['student@campus@campus', false]]) {
    const h = dormPortalFixture();
    const result = await dorm.login({ ...options(h), credentials: { ...credentials, username } });
    const logins = h.requests.filter(request => request.path.endsWith('/portal/login'));
    if (permitted) {
      assert.equal(logins[0].params.user_account, 'student@campus');
      assert.equal(result.success, true);
    } else {
      assert.equal(logins.length, 0);
      assert.equal(result.success, false);
      assert.equal(result.code, 'account_suffix_mismatch');
      assert.doesNotMatch(result.message, /student|fixture-secret/);
    }
  }
});

test('uses the configured empty suffix and device prefix without assuming @campus', async () => {
  for (const [customPerceive, prefix] of [['0', ',0,'], ['1', ',b,']]) {
    const h = dormPortalFixture({ config: { account_suffix: '', account_prefix: '1', custom_perceive: customPerceive } });
    await dorm.login({ ...options(h), credentials });
    assert.equal(h.requests.find(request => request.path.endsWith('/portal/login')).params.user_account, `${prefix}student`);
  }
});

test('query context overrides landing values and is encoded for each endpoint exactly as the page does', async () => {
  const h = dormPortalFixture({ config: { ep_http_port: '1801' }, script: "var jsVersion='4.2.9';" });
  const params = new URLSearchParams({
    wlanuserip: '203.0.113.9', client_mac: 'AA:BB:CC:DD:EE:01', vlanid: '42',
    UserV6IP: '2001:db8::1', wlanacip: '192.0.2.1', wlanacname: 'fixture-ac',
    apmac: '00-11-22-33-44-55', gw_id: 'AA-BB-CC-DD-EE-FF', ssid: 'fixture-dorm', areaID: 'fixture-area',
  });
  const result = await dorm.login({ ...options(h), portalUrl: `${portalUrl}?${params}`, credentials });
  const config = h.requests.find(request => request.path.endsWith('/page/loadConfig'));
  assert.equal(config.params.wlan_user_ip, Buffer.from('203.0.113.9').toString('base64'));
  assert.equal(config.params.wlan_user_ipv6, Buffer.from('2001:db8::1').toString('base64'));
  assert.equal(config.params.wlan_ac_ip, Buffer.from('192.0.2.1').toString('base64'));
  assert.equal(config.params.wlan_vlan_id, '42');
  assert.equal(config.params.wlan_user_ssid, 'fixture-dorm');
  assert.equal(config.params.wlan_user_areaid, 'fixture-area');
  assert.equal(config.params.wlan_ap_mac, '001122334455');
  assert.equal(config.params.gw_id, 'aabbccddeeff');
  const login = h.requests.find(request => request.path.endsWith('/portal/login'));
  assert.equal(login.params.wlan_user_ip, '203.0.113.9');
  assert.equal(login.params.wlan_user_ipv6, '2001:db8::1');
  assert.equal(login.params.wlan_user_mac, 'aabbccddee01');
  assert.equal(login.params.wlan_ac_ip, '192.0.2.1');
  assert.equal(login.params.wlan_ac_name, 'fixture-ac');
  assert.equal(login.params.jsVersion, '4.2.9');
  assert.equal(login.port, '1801');
  assert.equal(result.context.eportalBase, 'http://dorm.test:1801');
});

test('invalid query context cannot silently fall back to an older HTML address', () => {
  assert.throws(() => dorm.parseLanding(DORM_LANDING, `${portalUrl}?ip=not-an-ip`), /IPv4/);
  assert.throws(() => dorm.parseLanding(DORM_LANDING, `${portalUrl}?client_mac=not-a-mac`), /MAC/);
});

test('persisted context excludes arbitrary query credentials, userinfo and URL fragments', () => {
  const context = dorm.parseLanding(DORM_LANDING, 'http://fixture-user:fixture-password@dorm.test/a79.htm?ip=203.0.113.9&user_password=fixture-secret&token=fixture-token#fixture-fragment');
  assert.equal(context.landingUrl, portalUrl);
  assert.equal(context.clientIp, '203.0.113.9');
  assert.doesNotMatch(JSON.stringify(context), /fixture-user|fixture-password|fixture-secret|fixture-token|fixture-fragment/);
});

test('status bootstraps fresh context and verifies Radius with empty credentials, uppercase MAC and uint32 addresses', async () => {
  const h = dormPortalFixture({ statusResult: { result: 1 } });
  const result = await dorm.status({ ...options(h), portalUrl: `${portalUrl}?ip=203.0.113.9&mac=aa:bb:cc:dd:ee:ff` });
  assert.equal(result.online, true);
  assert.equal(result.environment, 'dorm');
  assert.equal(result.context.clientIp, '203.0.113.9');
  const status = h.requests.find(request => request.path.endsWith('/online_list'));
  assert.equal(status.params.user_account, '');
  assert.equal(status.params.user_password, '');
  assert.equal(status.params.wlan_user_mac, 'AABBCCDDEEFF');
  assert.equal(status.params.wlan_user_ip, '3405803785');
  assert.equal(status.params.curr_user_ip, '3405803785');
  assert.equal(h.requests.some(request => request.path.endsWith('/portal/login')), false);
  assert.equal(h.requests.some(request => request.path.endsWith('/drcom/chkstatus')), false);
});

test('status reuses a supplied fresh context without another bootstrap', async () => {
  const h = dormPortalFixture({ statusResult: { result: 'ok' } });
  const context = await dorm.bootstrap(options(h));
  h.requests.length = 0;
  const result = await dorm.status({ context, fetchImpl: h.fetchImpl });
  assert.equal(result.context, context);
  assert.equal(result.online, true);
  assert.equal(h.requests.length, 1);
});

test('the configured method zero selects chkstatus instead of Radius', async () => {
  const h = dormPortalFixture({ config: { check_online_method: '0' }, statusResult: { result: 0 } });
  const result = await dorm.status(options(h));
  assert.equal(result.online, false);
  assert.equal(h.requests.at(-1).path, '/drcom/chkstatus');
  assert.equal(h.requests.at(-1).port, '');
});

test('only explicit known status results can establish online or offline', async () => {
  for (const [result, online] of [[0, false], ['0', false], [1, true], ['1', true], ['ok', true]]) {
    const h = dormPortalFixture({ statusResult: { result } });
    assert.equal((await dorm.status(options(h))).online, online);
  }
  for (const statusResult of [{}, { result: null }, { result: 2 }, { result: false }, { result: 'unknown' }, null]) {
    const h = dormPortalFixture({ statusResult });
    await assert.rejects(dorm.status(options(h)), /在线状态响应无效/);
  }
});

test('unsupported login methods and invalid configuration never submit an authentication request', async () => {
  const unsupported = dormPortalFixture({ config: { login_method: '9' } });
  assert.equal((await dorm.login({ ...options(unsupported), credentials })).code, 'unsupported_login_method');
  assert.equal(unsupported.requests.some(request => request.path.endsWith('/portal/login')), false);
  for (const config of [{ account_suffix: [] }, { ep_http_port: '99999' }, { account_prefix: '7' }, { check_online_method: '7' }]) {
    const h = dormPortalFixture({ config });
    await assert.rejects(dorm.login({ ...options(h), credentials }));
    assert.equal(h.requests.some(request => request.path.endsWith('/portal/login')), false);
  }
});

test('permission errors reading the optional script remain visible instead of being disguised as a version fallback', async () => {
  const h = dormPortalFixture();
  const fetchImpl = async (url, init) => {
    if (new URL(url).pathname === '/a40.js') throw Object.assign(new Error('denied'), { code: 'EPERM' });
    return h.fetchImpl(url, init);
  };
  await assert.rejects(dorm.bootstrap({ portalUrl, fetchImpl }), { code: 'EPERM' });
});

test('uint32 conversion validates the address and never produces a negative signed integer', () => {
  assert.equal(dorm.ipv4ToUint32('0.0.0.0'), 0);
  assert.equal(dorm.ipv4ToUint32('255.255.255.255'), 4294967295);
  assert.equal(dorm.ipv4ToUint32('192.0.2.23'), 3221226007);
  assert.throws(() => dorm.ipv4ToUint32('256.1.2.3'), /IPv4/);
});

test('explicit logout still uses the selected context and injected transport', async () => {
  const h = dormPortalFixture();
  const context = await dorm.bootstrap(options(h));
  const result = await dorm.logout({ context, fetchImpl: h.fetchImpl });
  assert.equal(result.success, true);
  assert.equal(h.requests.at(-1).path, '/eportal/portal/logout');
});

test('only explicit credential rejection text is classified as a bad account or password', async () => {
  for (const message of ['用户名或密码错误', '密码不正确', '账号不存在', 'Invalid username or password', 'incorrect password']) {
    const h = dormPortalFixture({ loginResult: { result: 0, ret_code: 1, msg: `${message} fixture-account fixture-secret` } });
    const result = await dorm.login({ ...options(h), credentials });
    assert.equal(result.credentialRejected, true, message);
    assert.equal(result.code, 'credential_rejected');
    assert.doesNotMatch(result.message, /fixture-account|fixture-secret/);
  }
  for (const message of ['auth error9', 'AC authentication failed', '用户首次登录需修改密码', 'password policy expired', '账号已锁定', '']) {
    const h = dormPortalFixture({ loginResult: { result: 0, ret_code: 1, msg: message } });
    const result = await dorm.login({ ...options(h), credentials });
    assert.equal(result.credentialRejected, false, message);
    assert.equal(result.code, 'login_failed');
  }
});

test('portal busy and timeout responses keep their diagnosis instead of blaming credentials', async () => {
  for (const [ret_code, message, code] of [
    [3, 'AC auth busy', 'portal_busy'],
    [6, 'REQ_CHALLENGE timeout', 'portal_timeout'],
    [8, 'Radius authentication timeout', 'portal_timeout'],
    [10, 'Radius timeout', 'portal_timeout'],
    [undefined, '系统繁忙，请稍后', 'portal_busy'],
    [undefined, 'Radius authentication timeout', 'portal_timeout'],
  ]) {
    const h = dormPortalFixture({ loginResult: { result: 0, ret_code, msg: message } });
    const result = await dorm.login({ ...options(h), credentials });
    assert.equal(result.success, false);
    assert.notEqual(result.credentialRejected, true);
    assert.equal(result.code, code);
  }
});

test('an already-online portal response is only a candidate for subsequent session verification', async () => {
  const h = dormPortalFixture({ loginResult: { result: 0, ret_code: 2, msg: '终端IP已经在线' } });
  const result = await dorm.login({ ...options(h), credentials });
  assert.equal(result.success, true);
  assert.equal(result.code, 'already_online');
  assert.match(result.message, /复核/);
});
