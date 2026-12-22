// 逐页截取 deck 五页，用于检查版式与 3D/视差。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const URL_ = process.env.DECK_URL || 'http://127.0.0.1:4180/index.html';
const OUT = path.resolve('.box-agent-scratch/deck-shots');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e).slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errs.push('CONSOLE ' + m.text().slice(0, 200)); });
await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
await sleep(3200);
await mkdir(OUT, { recursive: true });
for (let i = 1; i <= 14; i++) {
  await page.screenshot({ path: path.join(OUT, 'p0' + String(i).padStart(2, '0') + '.png') });
  console.log('shot p' + String(i).padStart(2, '0'));
  if (i < 14) { await page.keyboard.press('ArrowRight'); await sleep(1700); }
}
console.log('错误：' + (errs.length ? JSON.stringify(errs) : '无'));
await browser.close();
process.exit(0);
