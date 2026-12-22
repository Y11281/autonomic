// 包装页采集：S11 数字 count-up 逐帧、S13 落版单帧。
import { createRequire } from 'node:module';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(new URL('../../viewer/package.json', import.meta.url));
const { chromium } = require('playwright');
const ROOT = path.resolve(process.argv[2] || '.');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: CHROME, headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-gpu', '--enable-unsafe-swiftshader', '--force_high_performance_gpu'],
});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });

// S11：180 帧
{
  const out = path.join(ROOT, '.box-agent-scratch/showcase/frames/s11');
  await mkdir(out, { recursive: true });
  const file = pathToFileURL(path.join(ROOT, 'evidence/showcase/pages/s11.html')).href;
  await page.goto(file, { waitUntil: 'load' });
  for (let i = 1; i <= 180; i++) {
    const p = (i - 1) / 179;
    await page.evaluate((pp) => {
      const q = new URLSearchParams({ p: String(pp) });
      // 页面脚本从 URL 读 p；这里直接改 DOM 更稳
      window.__setP && window.__setP(pp);
      if (!window.__setP) {
        const nums = [['n1', 106935530, 'b1', 0, .46], ['n2', 209656, 'b2', .3, .78], ['n3', 1841432979, 'b3', .58, 1]];
        const ease = (t) => 1 - Math.pow(1 - t, 3);
        for (const [id, target, badge, a, b] of nums) {
          const t = Math.max(0, Math.min(1, (pp - a) / (b - a)));
          document.getElementById(id).textContent = Math.round(target * ease(t)).toLocaleString('en-US');
          document.getElementById(badge).classList.toggle('on', pp >= b - 0.001);
        }
      }
    }, p);
    await page.screenshot({ path: path.join(out, 'f' + String(i).padStart(4, '0') + '.png') });
  }
  console.log('S11 180 帧完成');
}

// S13：单帧
{
  const out = path.join(ROOT, '.box-agent-scratch/showcase/frames/s13');
  await mkdir(out, { recursive: true });
  const file = pathToFileURL(path.join(ROOT, 'evidence/showcase/pages/s13.html')).href;
  await page.goto(file, { waitUntil: 'load' });
  await sleep(400);
  await page.screenshot({ path: path.join(out, 'f0001.png') });
  console.log('S13 单帧完成');
}

await browser.close();
process.exit(0);
