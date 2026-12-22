// 机位候选 2：相对机械臂工具点取多组机位，拍完拼成联络表挑构图。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || '.box-agent-scratch/showcase/cams2';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(body) {
  const r = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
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
for (let i = 0; i < 30; i++) {
  const h = await (await fetch(BASE + '/api/health')).json();
  if (!h.resetting && h.tick === 0) break;
  await sleep(100);
}
await cmd({ kind: 'step', seconds: 1439 / 60 });
await sleep(400);

const tool = await page.evaluate(() => window.twin.jointProbe('pt_160', 'tool').worldPosition);
console.log('tool=' + tool.map((v) => v.toFixed(2)).join(','));
const t = tool;
const variants = [
  { name: 'a_diag_hi', pos: [t[0] - 3.0, 2.5, t[2] + 3.0], tgt: [t[0], 1.9, t[2]] },
  { name: 'b_right_low', pos: [t[0] + 2.8, 1.45, t[2] + 2.2], tgt: [t[0], 2.0, t[2]] },
  { name: 'c_left_low', pos: [t[0] - 2.4, 1.4, t[2] + 2.4], tgt: [t[0], 2.0, t[2]] },
  { name: 'd_front_hi', pos: [t[0], 3.3, t[2] + 3.6], tgt: [t[0], 1.6, t[2]] },
  { name: 'e_side_close', pos: [t[0] - 2.4, 1.3, t[2] + 0.6], tgt: [t[0], 1.8, t[2]] },
  { name: 'f_diag_low', pos: [t[0] - 3.6, 1.35, t[2] + 3.2], tgt: [t[0], 1.9, t[2]] },
];

await mkdir(OUT, { recursive: true });
for (const v of variants) {
  await page.evaluate(([p, q]) => {
    window.twin.camera.position.set(p[0], p[1], p[2]);
    window.twin.controls.target.set(q[0], q[1], q[2]);
    window.twin.controls.update();
    window.twin.render();
  }, [v.pos, v.tgt]);
  await sleep(300);
  await page.screenshot({ path: path.join(OUT, v.name + '.png') });
  console.log('shot ' + v.name + ' pos=' + v.pos.map((x) => x.toFixed(2)).join(','));
}
await browser.close();
process.exit(0);
