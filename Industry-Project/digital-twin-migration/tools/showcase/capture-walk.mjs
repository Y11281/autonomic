// S10 巡检实录：过门卡进入 → 按住 W 前行 → 拖拽转向 → E 查看设备；录成视频后转 30 fps。
import { createRequire } from 'node:module';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const PORT = Number(process.env.DT_PORT || 4175);
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = '.box-agent-scratch/showcase/walk-video';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function cmd(body) {
  const r = await fetch(BASE + '/api/command', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({
  viewport: { width: 1920, height: 1080 },
  deviceScaleFactor: 1,
  recordVideo: { dir: OUT, size: { width: 1920, height: 1080 } },
});
const created = Date.now();
const marks = { created };
await page.goto(BASE + '/?view=walk', { waitUntil: 'load', timeout: 120000 });
await sleep(7000);
await cmd({ kind: 'resume' }); // 巡检要实时播放
marks.resume = Date.now();
await sleep(500);
await page.evaluate(() => {
  const b = document.getElementById('walk-enter');
  if (b && !b.disabled) b.click();
});
marks.clickEnter = Date.now();
await sleep(1800);
// 前行约 2.3 s（3.5 m/s ≈ 8 m）
marks.walkStart = Date.now();
await page.keyboard.down('w');
await sleep(2300);
await page.keyboard.up('w');
// 拖拽转向约 90°
marks.turn = Date.now();
await page.mouse.move(960, 560);
await page.mouse.down();
await page.mouse.move(1360, 560, { steps: 12 });
await page.mouse.up();
await sleep(700);
// 查看设备卡
marks.interactE = Date.now();
await page.keyboard.press('e');
await sleep(1200);
marks.end = Date.now();
await writeFile(path.join(OUT, 'timing.json'), JSON.stringify(marks, null, 1), 'utf8');
await page.close();
await browser.close();

const files = (await readdir(OUT)).filter((f) => f.endsWith('.webm'));
console.log('video files: ' + files.join(', '));
process.exit(0);
