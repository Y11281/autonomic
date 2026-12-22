// W1b 占比探针：在指定视口尺寸下测量 overview 三维视口 / 底部 analytics / 左右栏的实际像素占比，
// 并可选切换 screen-mode、折叠态、拖拽态后复测。只读几何，不改后端。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const size = (process.env.PROBE_SIZE || '1920x1080').split('x').map(Number);
const context = await chromium.launchPersistentContext(path.resolve('.cdp-w1b-probe'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: size[0], height: size[1] },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const page = context.pages()[0] ?? await context.newPage();
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => {
  const twin = window.twin;
  if (!twin?.model || !twin.dashboard?.getLastFrame?.()?.raw) return false;
  let meshes = 0;
  twin.model.traverseVisible(n => { if (n.isMesh) meshes++; });
  return meshes > 100;
}, null, { timeout: 120000 });
await page.waitForTimeout(800);

const measure = () => page.evaluate(() => {
  const rect = (id) => { const el = document.getElementById(id); if (!el) return null; const r = el.getBoundingClientRect(); return { id, w: Math.round(r.width), h: Math.round(r.height), area: Math.round(r.width * r.height), top: Math.round(r.top), left: Math.round(r.left) }; };
  const app = document.getElementById('app').getBoundingClientRect();
  const canvas = document.querySelector('#viewport canvas')?.getBoundingClientRect();
  return {
    viewportSize: { width: window.innerWidth, height: window.innerHeight },
    appArea: Math.round(app.width * app.height),
    viewport: rect('viewport'),
    analytics: rect('analytics'),
    aside: rect('resource-list') ? { ...rect('viewport'), } : null,
    left: (() => { const a = document.querySelector('#app aside'); const r = a?.getBoundingClientRect(); return r ? { w: Math.round(r.width), h: Math.round(r.height) } : null; })(),
    selection: rect('selection'),
    canvas: canvas ? { w: Math.round(canvas.width), h: Math.round(canvas.height), area: Math.round(canvas.width * canvas.height) } : null,
    screenMode: document.getElementById('app')?.classList.contains('screen-mode'),
    collapsed: document.getElementById('app')?.classList.contains('analytics-collapsed'),
    analyticsVar: getComputedStyle(document.getElementById('app')).getPropertyValue('--analytics-h').trim() || null,
  };
});

const fmt = (m) => {
  const vp = m.canvas || m.viewport;
  const shareOfApp = (m.canvas ? m.canvas.area : m.viewport.area) / m.appArea * 100;
  const shareOfWindow = (m.canvas ? m.canvas.area : m.viewport.area) / (m.viewportSize.width * m.viewportSize.height) * 100;
  return { size: m.viewportSize, canvas: m.canvas, viewport: m.viewport, analytics: m.analytics, selection: m.selection, left: m.left, screenMode: m.screenMode, collapsed: m.collapsed, analyticsVar: m.analyticsVar, shareOfAppPct: +shareOfApp.toFixed(1), shareOfWindowPct: +shareOfWindow.toFixed(1) };
};

const out = { default: fmt(await measure()) };
// 尝试折叠态（若实现了 data-collapse / 类名）
const collapsed = await page.evaluate(() => {
  const btn = document.getElementById('analytics-collapse') || document.querySelector('[data-action="collapse-analytics"]');
  if (btn) { btn.click(); return true; }
  return false;
});
out.collapseButtonFound = collapsed;
if (collapsed) { await page.waitForTimeout(500); out.collapsed = fmt(await measure()); await page.evaluate(() => { const b = document.getElementById('analytics-collapse') || document.querySelector('[data-action="collapse-analytics"]'); b?.click(); }); await page.waitForTimeout(400); }
// screen-mode
await page.evaluate(() => document.getElementById('screen-mode')?.click());
await page.waitForTimeout(500);
out.screenMode = fmt(await measure());
console.log(JSON.stringify(out, null, 2));
await context.close();
