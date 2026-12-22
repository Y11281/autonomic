#!/usr/bin/env node
// 用 viewer 的真实 factory.glb 离线渲染静态视图（整厂 / 机器人单元 / 缠膜出料区），
// 压成 WebP 后写入 website/scripts/factory-views.json，供 build_showsite.mjs 内嵌。
//
// 用法：node website/scripts/bake_factory_views.mjs [--port 4182]
// 依赖：viewer/node_modules/playwright（仓库内已有）。脚本会自行启动/关闭 viewer。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const argv = process.argv.slice(2);
const port = Number(argv[argv.indexOf('--port') + 1]) || 4182;
const BASE = 'http://127.0.0.1:' + port;
const shotDir = path.join(here, '.cache/factory-shots');
fs.mkdirSync(shotDir, { recursive: true });

const playwright = root.replaceAll('\\', '/') + '/viewer/node_modules/playwright/index.mjs';
const { chromium } = await import('file://' + playwright);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 启动 viewer（真实模型） ────────────────────────────────────────────────
const child = spawn(process.execPath, ['viewer/serve.mjs', '--port', String(port)], { cwd: root, stdio: 'ignore', windowsHide: true });
let up = false;
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch {}
  await sleep(700);
}
if (!up) { console.error('viewer failed to start'); try { child.kill(); } catch {}; process.exit(1); }

const browser = await chromium.launch();
const picks = [
  { k: 'overview', idx: '01 / 03', title: '整厂总览', desc: '真实工厂模型的整厂视角：三条货架通道、机器人码垛单元、柔性输送线与停靠工位同框。' },
  { k: 'robot', idx: '02 / 03', title: '机器人码垛单元', desc: '六轴机器人、码垛站与安全围栏的真实模型细节；货物与托盘按场景坐标摆放。' },
  { k: 'palletizing', idx: '03 / 03', title: '缠膜与出料区', desc: '码垛后的托盘、缠膜工位与输送线出料段；右侧为货架通道与地坪标线。' }
];

const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 2 });
await page.goto(BASE + '/?view=overview', { waitUntil: 'load', timeout: 180000 });
await sleep(26000); // 真实 factory.glb 66MB 加载 + 首帧

// 隐藏 viewer 的 UI 覆盖层，只留 WebGL canvas
await page.addStyleTag({ content: '#appbar{display:none!important}#views{top:0!important;height:100vh!important}#app{height:100vh!important}' });
await page.evaluate(() => {
  const canvas = document.querySelector('canvas');
  let el = canvas;
  while (el && el.parentElement && el.parentElement !== document.body) {
    const p = el.parentElement;
    for (const s of Array.from(p.children)) if (s !== el && s.nodeType === 1) s.style.display = 'none';
    el = p;
    if (p.id === 'views') break;
  }
  canvas.style.width = '100vw';
  canvas.style.height = '100vh';
  window.dispatchEvent(new Event('resize'));
});
await sleep(1800);

const box = await page.evaluate(() => { const c = document.querySelector('canvas'); const r = c.getBoundingClientRect(); return { x: 0, y: 0, w: Math.round(r.width), h: Math.round(r.height) }; });
const cp = async (name) => { await sleep(350); await page.screenshot({ path: path.join(shotDir, name + '.png'), clip: { x: box.x, y: box.y, width: box.w, height: box.h } }); };
const drag = async (dx, dy) => {
  const cx = box.w / 2, cy = box.h / 2;
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(cx + dx * i / 16, cy + dy * i / 16);
  await page.mouse.up(); await sleep(900);
};
const wheel = async (dy) => { await page.mouse.move(box.w / 2, box.h / 2); await page.mouse.wheel(0, dy); await sleep(900); };

// 三个机位：总览 → 机器人单元 → 缠膜出料区
await cp('overview');
await drag(-120, 0);
await drag(-240, 0); await cp('robot');
await wheel(-260); await cp('palletizing');

const views = [];
for (const p of picks) {
  const png = fs.readFileSync(path.join(shotDir, p.k + '.png')).toString('base64');
  const webp = await page.evaluate(async ({ png, maxW, q }) => {
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = 'data:image/png;base64,' + png; });
    const s = Math.min(1, maxW / img.naturalWidth);
    const cv = document.createElement('canvas');
    cv.width = Math.round(img.naturalWidth * s); cv.height = Math.round(img.naturalHeight * s);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return cv.toDataURL('image/webp', q);
  }, { png, maxW: 2200, q: 0.80 });
  views.push({ k: p.k, idx: p.idx, title: p.title, desc: p.desc, src: webp });
  console.log(p.k, (webp.length / 1024).toFixed(0) + 'KB');
}

const json = JSON.stringify({ views });
fs.writeFileSync(path.join(here, 'factory-views.json'), json);
console.log('[bake-views] wrote factory-views.json', (json.length / 1048576).toFixed(2) + 'MB');

await browser.close();
try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {}
