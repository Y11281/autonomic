// 宣传视频截图采集脚本 —— 智能仓储数字孪生系统
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const evidence = path.join(root, 'evidence', 'promo');
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
await mkdir(evidence, { recursive: true });

const { chromium } = await import('file:///' + path.join(root, 'viewer/node_modules/playwright/index.mjs').replace(/\\/g, '/'));
const context = await chromium.launchPersistentContext(path.join(root, '.cdp-promo'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));

async function command(kind) {
  await page.evaluate(async (k) => fetch('/api/command', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({kind:k}) }), kind);
}
async function shot(name, url = null, delay = 2500) {
  if (url) {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => document.querySelector('#resource-list button') || document.getElementById('dw-scene-toggle'), null, { timeout: 120000 }).catch(() => {});
  }
  await page.waitForTimeout(delay);
  await page.screenshot({ path: path.join(evidence, `${name}.png`) });
  console.log(`SHOT ${name}`);
}

// 复位仿真到 tick 0 静态（先导航，再发命令）
await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForTimeout(1500);
await command('pause');
await command('reset');

// 总览全景
await shot('overview-start', `${base}/?view=overview`);
// 推进至机械臂近景（鼠标拖拽相机）
const vpRect = await page.evaluate(() => document.querySelector('#viewport')?.getBoundingClientRect() || {left:0,top:0,width:1920,height:1080});
const cx = vpRect.left + vpRect.width / 2, cy = vpRect.top + vpRect.height / 2;
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 0; i < 10; i++) {
  await page.mouse.move(cx - 180 + i * 30, cy - 60 + i * 8, { steps: 4 });
  await page.waitForTimeout(60);
}
await page.mouse.up();
await page.waitForTimeout(3500);
await page.screenshot({ path: path.join(evidence, 'overview-arm-close.png') });
console.log('SHOT overview-arm-close');

// 巡检
await shot('walk-start', `${base}/?view=walk`);
for (let i = 0; i < 8; i++) {
  await page.keyboard.press('KeyW');
  await page.waitForTimeout(250);
}
await page.screenshot({ path: path.join(evidence, 'walk-advance.png') });
console.log('SHOT walk-advance');

// 设备管控
await shot('control-start', `${base}/?view=control`);
await page.mouse.click(cx, cy);
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(evidence, 'control-selected.png') });
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(evidence, 'control-panel.png') });
console.log('SHOT control-selected + control-panel');

// 数据大屏
await shot('datawall-2d', `${base}/?view=datawall`);
await page.click('#dw-scene-toggle');
await page.waitForTimeout(5000);
await page.screenshot({ path: path.join(evidence, 'datawall-scene.png') });
await page.click('#dw-scene-toggle');
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(evidence, 'datawall-back.png') });
console.log('SHOT datawall-2d+scene+back');

// KPI 健康面板
await shot('kpi-health', `${base}/?view=overview`);
console.log('SHOT kpi-health');

await context.close();
if (errors.length) {
  console.error('PAGE ERRORS:', errors.slice(0, 5));
  process.exit(1);
}
console.log('DONE. Screenshots in', evidence);
