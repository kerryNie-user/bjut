import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { buildServer } from '../dist-server/server/index.js';

const listeners = new Set();
let snapshot = { configured: true, state: 'unknown', environment: 'unknown', ssid: null, checking: true };
let reads = 0;
const push = value => { snapshot = { ...snapshot, ...value }; for (const listener of listeners) listener(snapshot); };
const app = buildServer({ databasePath: ':memory:', serveStatic: true, logger: false, networkService: {
  status: async () => snapshot,
  snapshot: () => { reads++; return snapshot; },
  subscribe: listener => { listeners.add(listener); listener(snapshot); return () => listeners.delete(listener); },
  login: async () => { throw new Error('The UI must not start automatic login'); },
} });
await app.listen({ host: '127.0.0.1', port: 4337 });
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
  const page = await browser.newPage();
  const errors = [];
  let dialogs = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('dialog', async dialog => { dialogs++; await dialog.dismiss(); });
  await page.goto('http://127.0.0.1:4337/network');
  await page.getByRole('button', { name: '立即联网' }).waitFor();
  const connected = performance.now();
  push({ state: 'captive', environment: 'campus', ssid: 'bjut_wifi', wifiConnected: true, portalUrl: 'http://wlgn.bjut.edu.cn/', authenticating: true });
  await page.getByRole('button', { name: '正在联网' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '正在联网' }).isDisabled(), true);
  const pendingPushMs = Math.round(performance.now() - connected);
  await page.getByRole('link', { name: '成绩明细', exact: true }).click();
  await page.getByRole('heading', { name: '成绩明细', exact: true }).waitFor();
  const verified = performance.now();
  push({ state: 'online', verification: 'portal', authenticating: false, checking: false });
  await page.getByLabel('网络状态', { exact: true }).getByText('校园认证已通过').waitFor();
  const verifiedPushMs = Math.round(performance.now() - verified);
  await page.getByRole('link', { name: '网络', exact: true }).click();
  await page.getByText('已认证', { exact: true }).waitFor();
  const dorm = performance.now();
  push({ environment: 'dorm', ssid: 'bjut-sushe-5G-test', portalUrl: 'http://10.21.221.98/', state: 'captive', verification: 'portal', authenticating: true });
  await page.getByRole('link', { name: '10.21.221.98', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '正在联网' }).isDisabled(), true);
  assert.equal(await page.getByText('宿舍认证已通过', { exact: true }).count(), 0);
  push({ state: 'online', authenticating: false });
  await page.getByLabel('网络状态', { exact: true }).getByText('宿舍认证已通过').waitFor();
  await page.getByText('已核验宿舍认证会话', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: '10.21.221.98', exact: true }).getAttribute('href'), 'http://10.21.221.98/');
  assert.equal(await page.getByText('校园认证已通过', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('link', { name: 'wlgn.bjut.edu.cn', exact: true }).count(), 0);
  const dormPushMs = Math.round(performance.now() - dorm);
  await page.screenshot({ path: '/tmp/bjut-network-events-dorm.png', fullPage: true });
  push({ ssid: 'Other Wi-Fi', environment: 'unknown', state: 'online', verification: 'internet', portalUrl: null });
  await page.getByText('Other Wi-Fi', { exact: true }).waitFor();
  await page.screenshot({ path: '/tmp/bjut-network-events.png', fullPage: true });
  assert.equal(dialogs, 0);
  assert.deepEqual(errors, []);
  assert.equal(listeners.size, 1);
  console.log(JSON.stringify({ pendingPushMs, verifiedPushMs, dormPushMs, sharedStreams: listeners.size, snapshotReads: reads, dialogs, errors, navigationWhileAuthenticating: true, campusToDorm: true }));
} finally {
  await browser.close();
  await app.close();
  assert.equal(listeners.size, 0);
}
