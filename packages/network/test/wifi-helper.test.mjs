import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';
import { readWifiHelperStatus, openWifiAuthorization } from '../src/wifi-helper.mjs';

const options = { platform: 'darwin', exists: () => true, appPath: '/Applications/BJUT Wi-Fi.app' };
const snapshot = { authorization: 'authorized', locationServicesEnabled: true, ssid: 'bjut_wifi' };
function files(args) {
  return { stdout: args[args.indexOf('--stdout') + 1], stderr: args[args.indexOf('--stderr') + 1] };
}
function launchSnapshot(value, inspect = async () => {}) {
  return async (command, args, { signal }) => {
    await inspect(command, args, signal);
    await writeFile(files(args).stdout, typeof value === 'string' ? value : JSON.stringify(value));
    return { code: 0, stdout: '', stderr: '' };
  };
}

test('missing or unsupported helper never launches an authorization request', async () => {
  const run = () => { throw new Error('must not run'); };
  assert.equal(await readWifiHelperStatus({ platform: 'darwin', exists: () => false, run }), null);
  assert.equal(await readWifiHelperStatus({ platform: 'win32', exists: () => true, run }), null);
});

test('status launches the app through open with fresh private files and removes them afterward', async () => {
  let captured;
  const result = await readWifiHelperStatus({ ...options, run: launchSnapshot(snapshot, async (command, args, signal) => {
    assert.equal(command, '/usr/bin/open');
    captured = files(args);
    assert.deepEqual(args, ['-n', '-g', '-W', '-a', options.appPath, '--stdout', captured.stdout, '--stderr', captured.stderr, '--args', '--status']);
    assert.equal(signal.aborted, false);
    assert.equal((await stat(dirname(captured.stdout))).mode & 0o777, 0o700);
    for (const path of [captured.stdout, captured.stderr]) {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      assert.equal(await readFile(path, 'utf8'), '');
    }
  }) });
  assert.deepEqual(result, snapshot);
  assert.equal(existsSync(dirname(captured.stdout)), false);
});

test('a valid fresh snapshot is accepted despite the short-lived open GetProcessPID diagnostic', async () => {
  const result = await readWifiHelperStatus({ ...options, run: async (_command, args) => {
    await writeFile(files(args).stdout, JSON.stringify(snapshot));
    await writeFile(files(args).stderr, 'GetProcessPID failed');
    return { code: 0, stdout: 'unrelated launcher output', stderr: 'GetProcessPID failed' };
  } });
  assert.deepEqual(result, snapshot);
});

test('launcher stdout or earlier snapshots cannot replace missing output from this launch', async () => {
  let priorPath;
  assert.deepEqual(await readWifiHelperStatus({ ...options, run: launchSnapshot(snapshot, async (_command, args) => { priorPath = files(args).stdout; }) }), snapshot);
  let nextPath;
  assert.equal(await readWifiHelperStatus({ ...options, run: async (_command, args) => {
    nextPath = files(args).stdout;
    return { code: 0, stdout: JSON.stringify(snapshot), stderr: '' };
  } }), null);
  assert.notEqual(nextPath, priorPath);
  assert.equal(existsSync(dirname(nextPath)), false);
});

test('concurrent status reads use separate files and return their own snapshots', async () => {
  const paths = new Set();
  const outputs = await Promise.all(['first wifi', 'second wifi'].map((ssid) => readWifiHelperStatus({
    ...options, run: launchSnapshot({ ...snapshot, ssid }, async (_command, args) => { paths.add(files(args).stdout); }),
  })));
  assert.equal(paths.size, 2);
  assert.deepEqual(outputs.map((value) => value.ssid), ['first wifi', 'second wifi']);
  for (const path of paths) assert.equal(existsSync(dirname(path)), false);
});

test('denied, disabled and redacted status never returns a claimed name', async () => {
  for (const value of [
    { ...snapshot, authorization: 'denied' },
    { ...snapshot, locationServicesEnabled: false },
    { ...snapshot, ssid: '<redacted>' },
  ]) {
    const result = await readWifiHelperStatus({ ...options, run: launchSnapshot(value) });
    assert.equal(result.ssid, null);
  }
});

test('malformed or oversized output is rejected and cleaned up', async () => {
  for (const value of ['invalid', '[]', '{}', '{"authorization":"authorized"}', 'x'.repeat(17_000)]) {
    let path;
    assert.equal(await readWifiHelperStatus({ ...options, run: launchSnapshot(value, async (_command, args) => { path = files(args).stdout; }) }), null);
    assert.equal(existsSync(dirname(path)), false);
  }
});

test('launch failure is a clean fallback', async () => {
  let path;
  assert.equal(await readWifiHelperStatus({ ...options, run: async (_command, args) => {
    path = files(args).stdout;
    throw new Error('open failed');
  } }), null);
  assert.equal(existsSync(dirname(path)), false);
});

test('an unresponsive launch is bounded, aborted and cleaned up without authorization', async () => {
  let path;
  let signal;
  const start = Date.now();
  assert.equal(await readWifiHelperStatus({ ...options, timeoutMs: 500, run: async (_command, args, launchOptions) => {
    path = files(args).stdout;
    signal = launchOptions.signal;
    assert.equal(args.includes('--authorize'), false);
    return new Promise(() => {});
  } }), null);
  assert.equal(signal.aborted, true);
  assert.ok(Date.now() - start < 2000);
  assert.equal(existsSync(dirname(path)), false);
});

test('complete output returns before open settles, and abort rejection cannot discard it', async () => {
  let path;
  let aborted = false;
  const start = Date.now();
  const result = await readWifiHelperStatus({ ...options, timeoutMs: 2000, run: async (_command, args, { signal }) => {
    path = files(args).stdout;
    await writeFile(path, JSON.stringify(snapshot));
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('open waiter aborted after successful output'));
    }, { once: true }));
  } });
  assert.deepEqual(result, snapshot);
  assert.equal(aborted, true);
  assert.ok(Date.now() - start < 1000);
  assert.equal(existsSync(dirname(path)), false);
  // The test runner also reports any unhandled rejection after this test ends.
  await new Promise((resolve) => setImmediate(resolve));
});

test('partial JSON is not accepted while open is still running', async () => {
  let path;
  let finishWriting;
  let started;
  const writing = new Promise((resolve) => { started = resolve; });
  let returned = false;
  const result = readWifiHelperStatus({ ...options, timeoutMs: 2000, run: async (_command, args, { signal }) => {
    path = files(args).stdout;
    await writeFile(path, '{"authorization":"authorized",');
    started();
    await new Promise((resolve) => { finishWriting = resolve; });
    await writeFile(path, JSON.stringify(snapshot));
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('waiter stopped')), { once: true }));
  } }).then((value) => { returned = true; return value; });
  await writing;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(returned, false);
  finishWriting();
  assert.deepEqual(await result, snapshot);
  assert.equal(existsSync(dirname(path)), false);
});

test('authorization UI is a separate explicit operation', async () => {
  const calls = [];
  await openWifiAuthorization({ ...options, run: async (command, args) => { calls.push([command, args]); return { code: 0 }; } });
  assert.deepEqual(calls, [['/usr/bin/open', ['-a', options.appPath, '--args', '--authorize']]]);
});
