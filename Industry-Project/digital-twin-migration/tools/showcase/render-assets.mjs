// 渲染 PPT 所需素材：干净的 3D 主视觉、官方站点两张、品牌标识。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const OUT = path.resolve('ppt_decks/showcase_deck_20261208/assets');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});

// 1) 干净 3D 主视觉
{
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto('http://127.0.0.1:4182/hero3d.html', { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
  await sleep(600);
  await page.screenshot({ path: path.join(OUT, 'hero3d.png') });
  console.log('hero3d.png');
  await page.close();
}

// 2) 官方站点两张
{
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto('http://127.0.0.1:4181/index.html', { waitUntil: 'load', timeout: 60000 });
  await sleep(4000);
  await page.screenshot({ path: path.join(OUT, 'site-hero.png') });
  console.log('site-hero.png');
  await page.evaluate(() => window.scrollTo(0, 980));
  await sleep(1600);
  await page.screenshot({ path: path.join(OUT, 'site-body.png') });
  console.log('site-body.png');
  await page.close();
}

// 3) 品牌标识（深灰方 + 蓝色十字定位）
{
  const page = await browser.newPage({ viewport: { width: 512, height: 512 }, deviceScaleFactor: 1 });
  await page.goto('http://127.0.0.1:4181/favicon.svg', { waitUntil: 'load', timeout: 30000 });
  await sleep(500);
  await page.screenshot({ path: path.join(OUT, 'logo.png'), omitBackground: true });
  console.log('logo.png');
  await page.close();
}

await browser.close();
process.exit(0);
