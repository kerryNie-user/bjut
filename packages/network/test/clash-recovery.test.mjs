import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClashRecoveryJournal } from '../src/clash-recovery.mjs';

const original = { mode: 'global', tun: { enable: true } };

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bjut-clash-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'config.json');
  const journalPath = join(directory, 'journal.json');
  await writeFile(configPath, JSON.stringify(original));
  const controller = async (method, path, body) => {
    if (method === 'GET') return JSON.parse(await readFile(configPath, 'utf8'));
    if (method === 'PATCH') await writeFile(configPath, JSON.stringify(body));
  };
  return { configPath, journalPath, controller, journal: new ClashRecoveryJournal(journalPath) };
}

function start(t, h, event) {
  const child = fork(new URL('./fixtures/clash-process.mjs', import.meta.url), [h.configPath, h.journalPath], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const closed = once(child, 'close');
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture did not become ready')), 5000);
    child.on('message', message => { if (message.event === event) { clearTimeout(timer); resolve(); } });
    child.on('error', error => { clearTimeout(timer); reject(error); });
  });
  return { child, closed, ready };
}

test('journal stores only the required snapshot with owner-only permissions and refuses live-owner recovery', async t => {
  const h = await fixture(t);
  const token = await h.journal.capture(original);
  const record = JSON.parse(await readFile(h.journalPath, 'utf8'));
  assert.deepEqual(Object.keys(record).sort(), ['original', 'ownerPid', 'token', 'version']);
  assert.deepEqual(record.original, original);
  assert.equal((await stat(h.journalPath)).mode & 0o777, 0o600);
  assert.deepEqual(await h.journal.recover(() => { throw new Error('must not modify a live transaction'); }), { restored: false, reason: 'owner_running' });
  await h.journal.clear('wrong-token');
  assert.equal(JSON.parse(await readFile(h.journalPath, 'utf8')).token, token);
  await h.journal.clear(token);
  await assert.rejects(readFile(h.journalPath), { code: 'ENOENT' });
});

test('SIGTERM during a pending pause response waits and restores without a late PATCH race', async t => {
  const h = await fixture(t);
  const p = start(t, h, 'pause-applied');
  await p.ready;
  p.child.kill('SIGTERM');
  assert.deepEqual(await p.closed, [143, null]);
  assert.deepEqual(await h.controller('GET'), original);
  await assert.rejects(readFile(h.journalPath), { code: 'ENOENT' });
});

test('SIGINT during authentication restores and clears the journal before exiting', async t => {
  const h = await fixture(t);
  const p = start(t, h, 'ready');
  await p.ready;
  p.child.kill('SIGINT');
  assert.deepEqual(await p.closed, [130, null]);
  assert.deepEqual(await h.controller('GET'), original);
  await assert.rejects(readFile(h.journalPath), { code: 'ENOENT' });
});

test('a separate process can recover an interrupted transaction after SIGKILL', async t => {
  const h = await fixture(t);
  const p = start(t, h, 'ready');
  await p.ready;
  p.child.kill('SIGKILL');
  await p.closed;
  assert.deepEqual(await h.controller('GET'), { mode: 'direct', tun: { enable: false } });
  assert.deepEqual(await h.journal.recover(h.controller), { restored: true });
  assert.deepEqual(await h.controller('GET'), original);
  assert.deepEqual(await h.journal.recover(h.controller), { restored: false, reason: 'no_pending_recovery' });
});

test('failed recovery retains its journal for a later verified retry', async t => {
  const h = await fixture(t);
  const p = start(t, h, 'ready');
  await p.ready;
  p.child.kill('SIGKILL');
  await p.closed;
  await assert.rejects(h.journal.recover(async () => { throw new Error('unavailable'); }), { code: 'CLASH_RESTORE_FAILED' });
  await stat(h.journalPath);
  assert.deepEqual(await h.journal.recover(h.controller), { restored: true });
});
