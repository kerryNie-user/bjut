import { chromium } from '@playwright/test';
import { buildServer } from '../dist-server/server/index.js';
const app = buildServer({ databasePath: ':memory:', serveStatic: true, logger: false });
await app.listen({ host: '127.0.0.1', port: 4337 });
const browser = await chromium.launch({ headless: true, channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.route('**/api/sync', route => route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({id: 1, startedAt:'now', finishedAt:null, status:'running', fetchedCount:0, insertedCount:0,updatedCount:0,errorCode:null,errorMessage:null})}));
  let completed = false;
  await page.route('**/api/network', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ configured:true, state: completed ? 'online' : 'unknown', environment:'campus', ssid:'bjut_wifi', checking: !completed }) }));
  const started = performance.now();
  await page.goto('http://127.0.0.1:4337/network');
  await page.getByRole('heading', {name:'网络连接',exact:true}).first().waitFor();
  await page.getByText('bjut_wifi', {exact:true}).first().waitFor();
  console.log(JSON.stringify({shellAndPartialMs:Math.round(performance.now()-started), partialVisible:true}));
  await page.getByRole('link', {name:'成绩明细'}).click();
  await page.getByRole('heading', {name:'成绩明细',exact:true}).waitFor();
  console.log('Navigation remained available during pending network verification');
  await page.getByRole('link', {name:'网络',exact:true}).click();
  completed = true;
  await page.getByText('已联网', {exact:true}).last().waitFor();
  await page.screenshot({path:'/tmp/bjut-network-ui.png',fullPage:true});
  console.log('Partial status updated to verified status without a page reload');
} finally { await browser.close(); await app.close(); }
