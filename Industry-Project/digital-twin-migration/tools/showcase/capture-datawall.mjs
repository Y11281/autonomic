// 数据大屏采集：S03（首帧 2D 值班墙）、S12（60.0 / 62.0 两帧）。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const ROOT = '.box-agent-scratch/showcase/frames';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(body) {
  const r = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) throw new Error(JSON.stringify(j));
  return j;
}
async function health() { return (await fetch(BASE + '/api/health')).json(); }
async function waitTick(t) {
  for (let i = 0; i < 600; i++) {
    const h = await health();
    if (h.tick >= t && !h.resetting) return;
    await sleep(100);
  }
  throw new Error('等待 tick ' + t + ' 超时');
}
async function stepTo(t) {
  let cur = (await health()).tick;
  while (cur < t) {
    const n = Math.min(3600, t - cur);
    await cmd({ kind: 'step', seconds: n / 60 });
    await waitTick(cur + n);
    cur += n;
  }
}

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

async function datawallFrame(file, tick) {
  await page.goto(BASE + '/?view=datawall', { waitUntil: 'load', timeout: 120000 });
  await sleep(4500); // 等 2D 值班墙与数据流就绪（不点三维开关，保持纯 2D）
  if (tick !== null) {
    await cmd({ kind: 'pause' });
    await cmd({ kind: 'reset' });
    await waitTick(0);
    await sleep(800);
    await stepTo(tick);
    await sleep(600);
  }
  // 遮掉墙钟与页签，保留右侧数据源胶囊
  await page.evaluate(() => {
    const clock = document.getElementById('appbar-clock');
    if (clock) clock.style.visibility = 'hidden';
  });
  await sleep(300);
  await page.screenshot({ path: file });
  console.log('datawall → ' + file + ' tick=' + ((await health()).tick));
}

await datawallFrame(path.join(ROOT, 's03/f0001.png'), 0);
await mkdir(path.join(ROOT, 's12'), { recursive: true });
await datawallFrame(path.join(ROOT, 's12/f0001.png'), 3600);
await datawallFrame(path.join(ROOT, 's12/f0002.png'), 3720);
await browser.close();
process.exit(0);
