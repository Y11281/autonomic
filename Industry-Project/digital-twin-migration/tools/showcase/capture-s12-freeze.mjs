// S12 第三帧：复位 → 走到 62.0 s → 等服务被外部停掉 → 截「冻结旧帧」画面。
// 与 shell 协作：写 .s12-ready 后等 .s12-go；截图后写 .s12-done。
import { createRequire } from 'node:module';
import { writeFile, access } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SH = '.box-agent-scratch/showcase';
const READY = path.join(SH, '.s12-ready');
const GO = path.join(SH, '.s12-go');
const DONE = path.join(SH, '.s12-done');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(body) {
  const r = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function health() { return (await fetch(BASE + '/api/health')).json(); }
async function waitTick(pred, label) {
  for (let i = 0; i < 600; i++) {
    const h = await health();
    if (pred(h)) return h;
    await sleep(100);
  }
  throw new Error('等待超时：' + label);
}
async function stepTo(t) {
  let cur = (await health()).tick;
  while (cur < t) {
    const n = Math.min(3600, t - cur);
    await cmd({ kind: 'step', seconds: n / 60 });
    await waitTick((h) => h.tick >= cur + n && !h.resetting, 'step ' + (cur + n));
    cur += n;
  }
}

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(BASE + '/?view=datawall', { waitUntil: 'load', timeout: 120000 });
await sleep(5000);
await cmd({ kind: 'pause' });
await cmd({ kind: 'reset' });
await waitTick((h) => !h.resetting && h.tick === 0, 'reset 关闸');
await sleep(800);
await stepTo(3720);
await sleep(700);
await page.evaluate(() => {
  const clock = document.getElementById('appbar-clock');
  if (clock) clock.style.visibility = 'hidden';
});
const before = await health();
console.log('就绪：tick=' + before.tick + ' clock=' + before.clock.toFixed(2));
await writeFile(READY, String(Date.now()), 'utf8');

// 等外部把服务停掉
for (let i = 0; i < 300; i++) {
  try { await access(GO); break; } catch { await sleep(200); }
}
console.log('收到 GO：等待状态机转 offline/stale');
await sleep(5000);
const status = await page.evaluate(() => {
  const mode = document.getElementById('source-mode');
  const link = document.getElementById('source-link');
  return { mode: mode ? mode.textContent.trim() : null, link: link ? link.textContent.trim() : null };
});
console.log('停服后状态：' + JSON.stringify(status));
await page.screenshot({ path: path.join(SH, 'frames/s12/f0003.png') });
console.log('已写 frames/s12/f0003.png');
await writeFile(DONE, String(Date.now()), 'utf8');
await browser.close();
process.exit(0);
