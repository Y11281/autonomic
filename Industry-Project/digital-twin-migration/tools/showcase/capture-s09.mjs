// S09 四视图：同一暂停 tick（3600）下分别截总览 / 巡检 / 管控 / 大屏（三维模式）。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '.box-agent-scratch/showcase/frames/s09';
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
    if (h.tick >= t && !h.resetting) return h;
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
await mkdir(OUT, { recursive: true });

async function shot(view, file, prep) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto(BASE + '/?view=' + view, { waitUntil: 'load', timeout: 120000 });
  await sleep(prep || 6000);
  await page.screenshot({ path: file });
  console.log(view + ' → ' + file + ' tick=' + (await health()).tick);
  await page.close();
}

await cmd({ kind: 'pause' });
await cmd({ kind: 'reset' });
await waitTick(0);
await sleep(600);
await stepTo(3600);
await sleep(600);
console.log('世界已停在 tick 3600');

await shot('overview', path.join(OUT, 'overview.png'), 6000);
// 巡检：先过门卡进入，再截
{
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto(BASE + '/?view=walk', { waitUntil: 'load', timeout: 120000 });
  await sleep(6000);
  await page.evaluate(() => {
    const b = document.getElementById('walk-enter');
    if (b && !b.disabled) b.click();
  });
  await sleep(1500);
  await page.screenshot({ path: path.join(OUT, 'walk.png') });
  console.log('walk → ' + path.join(OUT, 'walk.png') + ' tick=' + (await health()).tick);
  await page.close();
}
await shot('control', path.join(OUT, 'control.png'), 7000);
// 大屏三维：点开三维开关，等场景就绪
{
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto(BASE + '/?view=datawall', { waitUntil: 'load', timeout: 120000 });
  await sleep(6000);
  await page.evaluate(() => {
    const b = document.getElementById('dw-scene-toggle');
    if (b) b.click();
  });
  await sleep(9000);
  await page.screenshot({ path: path.join(OUT, 'datawall.png') });
  console.log('datawall(3D) → ' + path.join(OUT, 'datawall.png') + ' tick=' + (await health()).tick);
  await page.close();
}

await browser.close();
process.exit(0);
