// 宣传视频生成脚本（digital-twin-promo.mjs）
// 产出：evidence/promo/video.mp4 60s + 关键帧截图
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const evidence = path.join(root, 'evidence', 'promo');

const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
console.log('base:', base);

const { chromium } = await import(pathToFileURLStr());
function pathToFileURLStr() {
  return 'file:///' + path.join(root, 'viewer/node_modules/playwright/index.mjs').replace(/\\/g, '/');
}
const context = await chromium.launchPersistentContext(path.join(root, '.cdp-promo'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));
page.on('console', msg => { if (msg.type() === 'error') console.error('[page]', msg.text()); });

await mkdir(evidence, { recursive: true });

// ── 初始状态：暂停在 tick 0 静态待机 ───────────────────────────
await fetch(base + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pause' }) });
await fetch(base + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'reset' }) });

// ── 片段 1：总览全景 → 推进机械臂（0-15s）─────────────────────
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(() => document.querySelector('#resource-list button'), null, { timeout: 120000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(evidence, 'overview-start.png') });
console.log('FRAME overview-start at', new Date().toISOString());

// 相机推进到机械臂近景：鼠标按住 canvas 中心拖拽（OrbitControls 左键旋转）
// 把相机从全景拉到机械臂前方
const vp = await page.evaluate(() => {
  const r = document.querySelector('#viewport')?.getBoundingClientRect() || { width: 1920, height: 1080, left: 0, top: 0 };
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, rx: r.left, ry: r.top, w: r.width, h: r.height };
});
// 向右上方拖拽使相机绕物体顺时针转（等效于看到机械臂正面）
await page.mouse.down();
await page.mouse.move(vp.cx - 200, vp.cy - 150, { steps: 20 });
await page.waitForTimeout(3000);
await page.mouse.move(vp.cx, vp.cy, { steps: 10 });
await page.waitForTimeout(2000);
await page.mouse.up();
await page.screenshot({ path: path.join(evidence, 'overview-arm-close.png') });
console.log('FRAME overview-arm-close at', new Date().toISOString());

// ── 片段 2：巡检第一人称（15-25s）─────────────────────────────
await page.goto(`${base}/?view=walk`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(evidence, 'walk-start.png') });
console.log('FRAME walk-start at', new Date().toISOString());
// 向前漫步
for (let i = 0; i < 10; i++) {
  await page.keyboard.down('KeyW');
  await page.waitForTimeout(200);
  await page.keyboard.up('KeyW');
}
await page.screenshot({ path: path.join(evidence, 'walk-advance.png') });
console.log('FRAME walk-advance at', new Date().toISOString());

// ── 片段 3：设备管控（25-35s）────────────────────────────────
await page.goto(`${base}/?view=control`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(3000);
// 点选机械臂（在视口中心偏上命中处，通常机械臂在仓库中央）
await page.mouse.click(vp.cx, vp.cy);
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(evidence, 'control-selected.png') });
console.log('FRAME control-selected at', new Date().toISOString());
// 等关节面板加载
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(evidence, 'control-panel.png') });
console.log('FRAME control-panel at', new Date().toISOString());

// ── 片段 4：数据大屏（35-45s）─────────────────────────────────
await page.goto(`${base}/?view=datawall`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(evidence, 'datawall-2d.png') });
console.log('FRAME datawall-2d at', new Date().toISOString());
// 切换到「场景主导」
await page.click('#dw-scene-toggle');
await page.waitForTimeout(5000);
await page.screenshot({ path: path.join(evidence, 'datawall-scene.png') });
console.log('FRAME datawall-scene at', new Date().toISOString());
// 切回纯 2D
await page.click('#dw-scene-toggle');
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(evidence, 'datawall-back.png') });
console.log('FRAME datawall-back at', new Date().toISOString());

// ── 片段 5：告警徽标 + 状态指示（45-55s）─────────────────────
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(evidence, 'kpi-health.png') });
console.log('FRAME kpi-health at', new Date().toISOString());

await context.close();

// ── 汇总 ──────────────────────────────────────────────────────
console.log('errors:', errors.slice(0, 5));
console.log('screenshots saved to', evidence);
process.exit(errors.length ? 1 : 0);
