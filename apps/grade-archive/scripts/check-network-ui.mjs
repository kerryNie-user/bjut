import { chromium } from '@playwright/test';
import { networkSite } from '../tests/network-site.mjs';
const app=await networkSite({configured:true,state:'unknown',environment:'campus',ssid:'bjut_wifi',checking:true});
const browser = await chromium.launch({ headless: true, channel:"chrome",args:["--disable-crashpad-for-testing"] });
try {
  const page = await browser.newPage();
  const started = performance.now();
  await app.open(page);
  await page.getByRole('heading', {name:'网络连接',exact:true}).first().waitFor();
  await page.getByText('bjut_wifi', {exact:true}).first().waitFor();
  console.log(JSON.stringify({shellAndPartialMs:Math.round(performance.now()-started), partialVisible:true}));
  await page.getByRole('link', {name:'成绩明细'}).click();
  await page.getByRole('heading', {name:'成绩明细',exact:true}).waitFor();
  console.log('Navigation remained available during pending network verification');
  await page.getByRole('link', {name:'网络',exact:true}).click();
  app.push({state:'online',verification:'internet',checking:false});
  await page.getByText('已联网', {exact:true}).last().waitFor();
  console.log('Partial status updated to verified status without a page reload');
} finally { await browser.close(); await app.close(); }
