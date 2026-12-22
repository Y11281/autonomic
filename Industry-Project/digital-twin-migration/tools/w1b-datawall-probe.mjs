// W1b datawall 场景主导变体校验：默认纯 2D（无 canvas）→ 切换 → 三维出现并占比达标 → 切回销毁。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const size = (process.env.PROBE_SIZE || '1920x1080').split('x').map(Number);
const context = await chromium.launchPersistentContext(path.resolve('.cdp-w1b-dw'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true, viewport: { width: size[0], height: size[1] },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
const state = () => page.evaluate(() => {
  const root = document.getElementById('datawall-root');
  const rr = root.getBoundingClientRect();
  const host = document.getElementById('dw-scene');
  const canvas = document.querySelector('#dw-scene canvas');
  let meshes = 0;
  const grid = document.querySelector('.dw-grid')?.getBoundingClientRect();
  return {
    led: root.classList.contains('dw-scene-led'),
    hostHidden: host ? host.hidden : null,
    canvas: !!canvas,
    canvasW: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
    canvasH: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
    rootW: Math.round(rr.width), rootH: Math.round(rr.height),
    sceneSharePct: canvas ? +(canvas.getBoundingClientRect().width * canvas.getBoundingClientRect().height / (rr.width * rr.height) * 100).toFixed(1) : 0,
    gridW: grid ? Math.round(grid.width) : 0,
    toggleText: document.getElementById('dw-scene-toggle')?.textContent,
  };
});
const out = { size: { width: size[0], height: size[1] } };
await page.goto(`${base}/?view=datawall`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'), null, { timeout: 120000 });
await page.waitForTimeout(700);
out.defaultPure2D = await state();
// 切到场景主导
await page.click('#dw-scene-toggle');
await page.waitForFunction(() => {
  const c = document.querySelector('#dw-scene canvas');
  return !!c && c.getBoundingClientRect().height > 200;
}, null, { timeout: 120000 });
await page.waitForTimeout(1200);
out.sceneLed = await state();
await page.screenshot({ path: 'evidence/w1b-datawall-scene-led.png' });
// 切回纯 2D：验证销毁（canvas 消失）
await page.click('#dw-scene-toggle');
await page.waitForTimeout(600);
out.backTo2D = await state();
out.pageErrors = errors;
console.log(JSON.stringify(out, null, 2));
await context.close();
