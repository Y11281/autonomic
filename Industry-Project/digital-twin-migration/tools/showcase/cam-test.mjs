// 机位候选测试：一次加载，读关节世界坐标，按多个候选机位各拍一张，供挑构图。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.argv[2] || '.box-agent-scratch/showcase/cams';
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

const probes = await page.evaluate(() => {
  const ids = ['pt_160', 'pt_162', 'pt_151', 'pt_208', 'pt_209', 'pt_216'];
  const links = ['tool', 'basePivot', 'deck', 'arm', 'body', 'j1'];
  const out = {};
  for (const id of ids) {
    out[id] = {};
    for (const link of links) {
      try {
        const r = window.twin.jointProbe(id, link);
        out[id][link] = r && r.worldPosition ? r.worldPosition : (r && r.error) || null;
      } catch (e) { out[id][link] = 'ERR ' + String(e).slice(0, 80); }
    }
  }
  return { out, camera: window.twin.camera.position.toArray(), target: window.twin.controls.target.toArray() };
});
console.log('probes ' + JSON.stringify(probes, null, 1).slice(0, 4000));

await mkdir(OUT, { recursive: true });
const tool = probes.out['pt_160'] && probes.out['pt_160']['tool'];
const base = Array.isArray(tool) ? [tool[0], 0.4, tool[2]] : [4.4, 0.4, -1.0];
const cam = (dx, dy, dz) => [base[0] + dx, dy, base[2] + dz];

const tests = [
  { name: 'c1 front-left 3m', pos: cam(-3.2, 1.3, 3.2), tgt: [base[0], 1.9, base[2]] },
  { name: 'c2 front-right 3m', pos: cam(3.2, 1.3, 3.2), tgt: [base[0], 1.9, base[2]] },
  { name: 'c3 back-left 3.5m', pos: cam(-3.5, 1.4, -3.5), tgt: [base[0], 1.9, base[2]] },
  { name: 'c4 conveyor side 4m', pos: cam(0.5, 1.25, 4.2), tgt: [base[0], 1.7, base[2]] },
  { name: 'c5 wide 7m', pos: cam(-5.5, 3.2, 5.5), tgt: [base[0] + 1.5, 1.0, base[2] + 1.5] },
  { name: 'c6 low near 2.4m', pos: cam(-1.8, 1.15, 1.8), tgt: [base[0], 2.2, base[2]] },
];

for (const t of tests) {
  await page.evaluate(([p, q]) => {
    window.twin.camera.position.set(p[0], p[1], p[2]);
    window.twin.controls.target.set(q[0], q[1], q[2]);
    window.twin.controls.update();
    window.twin.render();
  }, [t.pos, t.tgt]);
  await sleep(300);
  const file = path.join(OUT, t.name.replace(/\s+/g, '_') + '.png');
  await page.screenshot({ path: file });
  console.log('shot ' + file + ' pos=' + t.pos.map((v) => v.toFixed(2)).join(',') + ' tgt=' + t.tgt.map((v) => v.toFixed(2)).join(','));
}
await browser.close();
process.exit(0);
