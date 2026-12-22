// S02/S04 机位候选：固定机位与锚点机位混合，一次出 8 张拼联络表。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || '.box-agent-scratch/showcase/cams3';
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
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
await page.goto(BASE + '/?view=overview', { waitUntil: 'load', timeout: 120000 });
await page.waitForFunction(() => !!window.twin && !!window.twin.model, null, { timeout: 120000 });
await sleep(2500);
await page.keyboard.press('f');
await sleep(300);
await page.evaluate(() => {
  for (const sel of ['#appbar', '#hud-strip', '#selection', '#message', '#hotspot-tip', '.viewport-tools', '.viewport-bottom', 'footer', '#analytics']) {
    for (const el of document.querySelectorAll(sel)) el.style.display = 'none';
  }
});
await cmd({ kind: 'pause' });
await cmd({ kind: 'reset' });
for (let i = 0; i < 60; i++) { const h = await health(); if (!h.resetting && h.tick === 0) break; await sleep(100); }
await stepTo(1200);
await sleep(500);

const layerDeck = await page.evaluate(() => window.twin.jointProbe('pt_151', 'deck').worldPosition);
console.log('pt_151 deck = ' + layerDeck.map((v) => v.toFixed(2)).join(','));

await mkdir(OUT, { recursive: true });
const shots = [
  ['s02a', [-6, 7, 10], [8, 0.5, -4]],
  ['s02b', [2, 6, 16], [10, 0.5, -6]],
  ['s02c', [-10, 8, 14], [8, 0.5, -6]],
  ['s02d', [-4, 10, 2], [10, 0.5, -6]],
  ['s04a', [layerDeck[0], 2.4, layerDeck[2] + 3.2], [layerDeck[0], layerDeck[1] - 0.2, layerDeck[2]]],
  ['s04b', [layerDeck[0] + 2.4, 1.0, layerDeck[2] + 1.6], layerDeck],
  ['s04c', [layerDeck[0], 1.6, layerDeck[2] - 2.6], layerDeck],
  ['s04d', [layerDeck[0] - 1.6, 2.0, layerDeck[2] + 1.6], layerDeck],
];

for (const [name, pos, tgt] of shots) {
  await page.evaluate(([p, q]) => {
    window.twin.camera.position.set(p[0], p[1], p[2]);
    window.twin.controls.target.set(q[0], q[1], q[2]);
    window.twin.controls.update();
    window.twin.render();
  }, [pos, tgt]);
  await sleep(250);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
  console.log('shot ' + name + ' pos=' + pos.map((v) => v.toFixed(1)).join(','));
}
await browser.close();
process.exit(0);
