import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createPhysicalDormFetch, resolveDormAddress } from '../src/physical-dorm.mjs';
import { isTransportError } from '../src/protocol.mjs';

function macRun(address = '127.0.0.1') {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    return { code: 0, stdout: args[0] === '-listallhardwareports' ? 'Hardware Port: Wi-Fi\nDevice: en0\n' : address, stderr: '' };
  };
  return { run, calls };
}

async function fixture(handler) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const seen = [];
  const system = macRun();
  const fetch = createPhysicalDormFetch({ ...system, platform: 'darwin', request: (options, callback) => {
    seen.push(options);
    return http.request({ ...options, hostname: '127.0.0.1' }, callback);
  } });
  return {
    fetch, seen, system, base: 'http://10.21.221.98:' + server.address().port,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

test('reads the physical Wi-Fi address without DNS or system proxy commands', async () => {
  const system = macRun('10.126.2.3');
  assert.equal(await resolveDormAddress({ ...system, platform: 'darwin' }), '10.126.2.3');
  assert.deepEqual(system.calls, [
    ['/usr/sbin/networksetup', '-listallhardwareports'], ['/usr/sbin/ipconfig', 'getifaddr', 'en0'],
  ]);
  const denied = () => Promise.resolve({ code: 1, stdout: '', stderr: 'Operation not permitted' });
  await assert.rejects(resolveDormAddress({ platform: 'darwin', run: denied }), { code: 'EACCES' });
});

test('selects a Windows physical Wi-Fi address without requiring DHCP DNS', async () => {
  let script;
  const address = await resolveDormAddress({ platform: 'win32', run: async (_exe, args) => {
    script = args.at(-1); return { code: 0, stdout: '10.126.2.3\r\n' };
  } });
  assert.equal(address, '10.126.2.3');
  assert.match(script, /Native 802\.11/);
  assert.doesNotMatch(script, /DNS/);
  await assert.rejects(resolveDormAddress({ ...macRun(''), platform: 'darwin' }), error => {
    assert.equal(error.code, 'NETWORK_CHANGED');
    assert.equal(isTransportError(error), false);
    return true;
  });
});

test('binds to the physical address and decodes compressed GBK portal content', async () => {
  const gbk = Buffer.concat([Buffer.from('<title>'), Buffer.from('b2e2cad4', 'hex'), Buffer.from('</title>')]);
  const f = await fixture((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=gbk', 'content-encoding': 'gzip' });
    res.end(gzipSync(gbk));
  });
  try {
    const response = await f.fetch(f.base + '/a79.htm');
    assert.equal(await response.text(), '<title>测试</title>');
    assert.equal(response.headers.get('content-encoding'), null);
    assert.equal(f.seen[0].hostname, '10.21.221.98');
    assert.equal(f.seen[0].localAddress, '127.0.0.1');
    assert.equal(f.seen[0].headers.host, new URL(f.base).host);
    assert.equal(f.seen[0].agent, false);
  } finally { await f.close(); }
});

test('decodes a GBK script without a charset and preserves UTF-8 JSONP', async () => {
  const f = await fixture((req, res) => {
    if (req.url === '/a40.js') res.end(gzipSync(Buffer.concat([Buffer.from('//'), Buffer.from('b2e2cad4', 'hex')])));
    else res.end('cb({"msg":"已在线"});');
  });
  try {
    assert.equal(await (await f.fetch(f.base + '/a40.js')).text(), '//测试');
    assert.equal(await (await f.fetch(f.base + '/status')).text(), 'cb({"msg":"已在线"});');
  } finally { await f.close(); }
});

test('refuses foreign hosts and stale client IPs before sending a request', async () => {
  const f = await fixture((_req, res) => res.end('ok'));
  try {
    await assert.rejects(f.fetch('http://example.invalid/a79.htm'), /已确认/);
    await assert.rejects(f.fetch(f.base + '/eportal/portal/login?wlan_user_ip=10.126.2.3'), { code: 'NETWORK_CHANGED' });
    await assert.rejects(f.fetch(f.base + '/eportal/portal/online_list?wlan_user_ip=170787331'), { code: 'NETWORK_CHANGED' });
    assert.equal(f.seen.length, 0);
    for (const path of [
      '/eportal/portal/login?wlan_user_ip=127.0.0.1',
      '/eportal/portal/online_list?wlan_user_ip=2130706433',
      '/eportal/portal/page/loadConfig?wlan_user_ip=' + encodeURIComponent(Buffer.from('127.0.0.1').toString('base64')),
    ]) assert.equal(await (await f.fetch(f.base + path)).text(), 'ok');
    assert.equal(f.seen.length, 3);
  } finally { await f.close(); }
});

test('cancels a stalled response and rejects interrupted bodies', async () => {
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const f = await fixture((_req, res) => { res.writeHead(200); res.write('partial'); started(); });
  try {
    const controller = new AbortController();
    const result = f.fetch(f.base + '/a79.htm', { signal: controller.signal });
    const rejected = assert.rejects(result, error => {
      assert.equal(error.name, 'AbortError');
      assert.equal(isTransportError(error), false);
      return true;
    });
    await ready;
    controller.abort();
    await rejected;
    const preCancelled = AbortSignal.abort();
    const count = f.system.calls.length;
    await assert.rejects(f.fetch(f.base + '/a79.htm', { signal: preCancelled }));
    assert.equal(f.system.calls.length, count);
  } finally { await f.close(); }
});

test('cancels an in-flight address query without starting another command or HTTP request', async () => {
  const controller = new AbortController();
  let finish;
  let calls = 0;
  const fetch = createPhysicalDormFetch({ platform: 'darwin', run: () => {
    calls++;
    return new Promise(resolve => { finish = resolve; });
  }, request: () => { throw new Error('must not connect'); } });
  const pending = fetch('http://10.21.221.98/a79.htm', { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: 'AbortError' });
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await rejected;
  finish({ code: 0, stdout: 'Hardware Port: Wi-Fi\nDevice: en0\n' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
});
