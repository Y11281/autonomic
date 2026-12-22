// W1b 拖拽/持久化/组合态校验：模拟分隔条指针拖拽改高 → 复测占比 → reload 验证 localStorage 复原。
// 只读几何 + 触发前端已有的 pointer 事件，不触碰后端。用完即关（由调用方负责 context 生命周期外的进程卫生）。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const size = (process.env.PROBE_SIZE || '1920x1080').split('x').map(Number);
const context = await chromium.launchPersistentContext(path.resolve('.cdp-w1b-drag'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: size[0], height: size[1] },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
const ready = () => page.waitForFunction(() => {
  const twin = window.twin;
  if (!twin?.model || !twin.dashboard?.getLastFrame?.()?.raw) return false;
  let meshes = 0; twin.model.traverseVisible(n => { if (n.isMesh) meshes++; });
  return meshes > 100;
}, null, { timeout: 120000 });
const measure = () => page.evaluate(() => {
  const app = document.getElementById('app').getBoundingClientRect();
  const canvas = document.querySelector('#viewport canvas')?.getBoundingClientRect();
  return {
    canvasH: canvas ? Math.round(canvas.height) : null,
    shareAppPct: canvas ? +(canvas.width * canvas.height / (app.width * app.height) * 100).toFixed(1) : null,
    analyticsVar: getComputedStyle(document.getElementById('app')).getPropertyValue('--analytics-h').trim() || null,
    stored: (() => { try { return { h: localStorage.getItem('dt.overview.analyticsH'), c: localStorage.getItem('dt.overview.analyticsCollapsed') }; } catch { return null; } })(),
    collapsed: document.getElementById('app').classList.contains('analytics-collapsed'),
    screenMode: document.getElementById('app').classList.contains('screen-mode'),
  };
});
const out = {};
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await ready(); await page.waitForTimeout(600);
out.beforeDrag = await measure();

// 拖拽分隔条：从当前 top 向上拖 120px（缩小数据舱 → 抬高三维）。
const box = await page.locator('#analytics-split').boundingBox();
await page.mouse.move(box.x + 300, box.y + 4);
await page.mouse.down();
await page.mouse.move(box.x + 300, box.y - 120, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(400);
out.afterDragUp = await measure();

// reload：验证持久化复原。
await page.reload({ waitUntil: 'domcontentloaded' });
await ready(); await page.waitForTimeout(400);
out.afterReload = await measure();

// 组合态：大屏 + 折叠（最大场景占比）。
await page.evaluate(() => document.getElementById('screen-mode')?.click());
await page.waitForTimeout(200);
await page.evaluate(() => document.getElementById('analytics-collapse')?.click());
await page.waitForTimeout(400);
out.screenCollapsed = await measure();

console.log(JSON.stringify(out, null, 2));
await context.close();
