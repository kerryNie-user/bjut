import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareCampus } from '../src/prepare-campus.mjs';

function harness({ mode = 'rule', tun = true, intercept = () => {} } = {}) {
  const calls = [];
  const journalCalls = [];
  let config = { mode, tun: { enable: tun } };
  const controller = async (method, path, body) => {
    calls.push([method, path, body]);
    const apply = () => { config = structuredClone(body); };
    const replacement = await intercept({ method, path, body, apply, calls });
    if (replacement !== undefined) return replacement;
    if (method === 'PATCH') apply();
    if (method === 'GET') return structuredClone(config);
  };
  const journal = {
    recover: async () => ({ restored: false }),
    capture: async original => { journalCalls.push(['capture', structuredClone(original), calls.length]); return 'token'; },
    clear: async token => { journalCalls.push(['clear', token]); },
  };
  return { controller, journal, calls, journalCalls, config: () => config };
}

test('uses only the controller, journals before changes, flushes both caches, and restores exact state', async () => {
  const h = harness({ mode: 'global' });
  const operation = await prepareCampus(h);
  assert.deepEqual(h.config(), { mode: 'direct', tun: { enable: false } });
  assert.deepEqual(h.journalCalls, [['capture', { mode: 'global', tun: { enable: true } }, 1]]);
  assert.deepEqual(h.calls.map(([method, path]) => [method, path]), [
    ['GET', '/configs'], ['PATCH', '/configs'],
    ['POST', '/cache/dns/flush'], ['POST', '/cache/fakeip/flush'], ['GET', '/configs'],
  ]);
  await operation.restore();
  assert.deepEqual(h.config(), { mode: 'global', tun: { enable: true } });
  assert.deepEqual(h.calls.slice(-2).map(([method, path]) => [method, path]), [['PATCH', '/configs'], ['GET', '/configs']]);
  assert.deepEqual(h.journalCalls.at(-1), ['clear', 'token']);
  const count = h.calls.length;
  await operation.restore();
  assert.equal(h.calls.length, count);
});

test('preserves an originally disabled TUN', async () => {
  const h = harness({ tun: false });
  const operation = await prepareCampus(h);
  await operation.restore();
  assert.deepEqual(h.config(), { mode: 'rule', tun: { enable: false } });
});

test('does not write state if the original snapshot is missing or invalid', async () => {
  for (const snapshot of [{}, { mode: 'rule', tun: {} }, { mode: 'invalid', tun: { enable: true } }]) {
    const h = harness({ intercept: () => snapshot });
    await assert.rejects(prepareCampus(h), /无法读取 Clash 原状态/);
    assert.deepEqual(h.calls.map(call => call[0]), ['GET']);
    assert.equal(h.journalCalls.length, 0);
  }
});

test('does not pause Clash when the recovery journal cannot be persisted', async () => {
  const h = harness();
  h.journal.capture = async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
  await assert.rejects(prepareCampus(h), { code: 'EACCES' });
  assert.deepEqual(h.calls.map(call => call[0]), ['GET']);
});

test('refuses to overlap another live authentication transaction', async () => {
  const h = harness();
  h.journal.recover = async () => ({ reason: 'owner_running' });
  await assert.rejects(prepareCampus(h), /另一校园认证/);
  assert.equal(h.calls.length, 0);
});

test('restores even when a failed pause response already applied the configuration', async () => {
  const h = harness({ intercept: ({ method, body, apply }) => {
    if (method === 'PATCH' && body.mode === 'direct') { apply(); throw new Error('response lost'); }
  } });
  await assert.rejects(prepareCampus(h), /response lost/);
  assert.deepEqual(h.config(), { mode: 'rule', tun: { enable: true } });
});

test('restores on failure of either cache flush', async () => {
  for (const failedPath of ['/cache/dns/flush', '/cache/fakeip/flush']) {
    const h = harness({ intercept: ({ path }) => { if (path === failedPath) throw new Error('flush failed'); } });
    await assert.rejects(prepareCampus(h), /flush failed/);
    assert.deepEqual(h.config(), { mode: 'rule', tun: { enable: true } });
  }
});

test('restores if the pause verification does not match', async () => {
  const h = harness({ intercept: ({ method, calls }) => {
    if (method === 'GET' && calls.length === 5) return { mode: 'rule', tun: { enable: true } };
  } });
  await assert.rejects(prepareCampus(h), /暂停复核失败/);
  assert.deepEqual(h.config(), { mode: 'rule', tun: { enable: true } });
});

test('reports restoration failures and allows a later restoration retry', async () => {
  let denyRestore = true;
  const h = harness({ intercept: ({ method, body }) => {
    if (method === 'PATCH' && body.mode === 'rule' && denyRestore) throw new Error('controller unavailable');
  } });
  const operation = await prepareCampus(h);
  await assert.rejects(operation.restore(), { code: 'CLASH_RESTORE_FAILED' });
  assert.equal(h.journalCalls.some(call => call[0] === 'clear'), false);
  denyRestore = false;
  await operation.restore();
  assert.equal(h.config().mode, 'rule');
});

test('does not hide a failed rollback behind the original preparation error', async () => {
  const h = harness({ intercept: ({ method, body }) => {
    if (method === 'POST') throw new Error('flush failed');
    if (method === 'PATCH' && body.mode === 'rule') throw new Error('rollback failed');
  } });
  await assert.rejects(prepareCampus(h), { code: 'CLASH_RESTORE_FAILED' });
});

test('fails restoration when the controller reports a different restored state', async () => {
  const h = harness({ intercept: ({ method, calls }) => {
    if (method === 'GET' && calls.length === 7) return { mode: 'direct', tun: { enable: false } };
  } });
  const operation = await prepareCampus(h);
  await assert.rejects(operation.restore(), { code: 'CLASH_RESTORE_FAILED' });
});

test('serializes concurrent restoration calls into one verified transaction', async () => {
  const h = harness();
  const operation = await prepareCampus(h);
  await Promise.all([operation.restore(), operation.restore(), operation.restore()]);
  assert.equal(h.calls.filter(call => call[0] === 'PATCH').length, 2);
});
