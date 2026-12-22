// S12 第三帧：把页面网络切离线，等状态机转 offline/stale，截「保留旧帧」的画面。
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(body) {
  const r = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}
async function health() { return (await fetch(BASE + '/api/health')).json(); }
async function stepTo(t) {
  let cur = (await health()).tick;
  while (cur < t) {
    const n = Math.min(3600, t - cur);
    await cmd({ kind: 'step', seconds: n / 60 });
    for (let i = 0; i < 600; i++) { const h = await health(); if (h.tick >= cur + n && !h.resetting) break; await sleep(100); }
    cur += n;
  }
}

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const page = await context.newPage();
await page.goto(BASE + '/?view=datawall', { waitUntil: 'load', timeout: 120000 });
await sleep(5000);
await cmd({ kind: 'pause' });
await stepTo(3720);
await sleep(700);
// 客户端离线：页面保留最后一帧，数据源胶囊应转 offline/stale
await context.setOffline(true);
await sleep(4500);
const status = await page.evaluate(() => {
  const mode = document.getElementById('source-mode');
  const link = document.getElementById('source-link');
  return { mode: mode ? mode.textContent.trim() : null, link: link ? link.textContent.trim() : null };
});
console.log('离线后状态：' + JSON.stringify(status) + ' tick=' + (await health()).tick);
await page.evaluate(() => {
  const clock = document.getElementById('appbar-clock');
  if (clock) clock.style.visibility = 'hidden';
});
await page.screenshot({ path: path.join('.box-agent-scratch/showcase/frames/s12/f0003.png') });
console.log('已写 frames/s12/f0003.png');
await browser.close();
process.exit(0);
