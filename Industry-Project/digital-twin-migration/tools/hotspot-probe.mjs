// 三维设备热点探针（非驱动验收门，UI 交互层专用）：
//   1) 状态圆点已按用户裁决（2026-11-23）整体删除：断言 #show-markers 复选框不复存在；
//   2) 画布上扫网格找到真实热点：悬停浮层出现，内容是真实设备名 + 当前状态；
//   3) 点这个浮层对应的设备热区，选中的必须是同一台设备（详情抽屉第一行名称逐字相同）——
//      这一条是"热点真绑在模型上"与"画了个像热点的东西"的分水岭；
//   4) 告警徽标点击后数据舱展开且焦点落到告警面板。
// 用法：先起 viewer/serve.mjs，再 node tools/hotspot-probe.mjs。单页面串行，用完即关。
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const STEP = Number(process.env.HOTSPOT_STEP || 46);

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === undefined ? '' : ' · ' + JSON.stringify(detail)}`);
}

const context = await chromium.launchPersistentContext(path.resolve('.cdp-hotspot'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1920, height: 1080 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
});
const page = context.pages()[0] ?? await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(String(error)));

await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.evaluate(() => localStorage.clear()).catch(() => {});
await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => document.querySelector('#resource-list button'), null, { timeout: 120000 });
// 首帧到位后状态点才会按真实包围盒锚定；过早扫描会一个热点都找不到。
await page.waitForFunction(() => document.querySelector('#kpi-active')?.textContent !== '0', null, { timeout: 60000 }).catch(() => {});
await page.waitForTimeout(2500);

check('markers-checkbox-removed', await page.$('#show-markers') === null, { removed: await page.$('#show-markers') === null });
const chip = await page.evaluate(() => {
  const node = document.getElementById('alarm-chip');
  return node ? { count: node.querySelector('.n')?.textContent, cls: node.className, label: node.getAttribute('aria-label') } : null;
});
check('alarm-chip-present', chip && /^\d+$/.test(String(chip.count)), chip);

const box = await page.evaluate(() => {
  const rect = document.querySelector('#viewport').getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
});
// 相机默认是全景，状态点铺满画面；按网格扫，命中即记录（含标签文本，随后逐字比对）。
let hit = null;
const hits = [];
outer: for (let y = box.y + box.height * 0.18; y < box.y + box.height * 0.92; y += STEP) {
  for (let x = box.x + box.width * 0.12; x < box.x + box.width * 0.88; x += STEP) {
    await page.mouse.move(x, y);
    const tip = await page.evaluate(() => {
      const node = document.getElementById('hotspot-tip');
      if (!node || node.dataset.show !== 'true') return null;
      return {
        name: node.querySelector('b')?.textContent ?? '',
        state: node.querySelector('.st')?.textContent ?? '',
        transform: node.style.transform,
      };
    });
    if (!tip || !tip.name) continue;
    hits.push({ x: Math.round(x), y: Math.round(y), ...tip });
    if (!hit) hit = { x, y, ...tip };
    else break outer;
  }
}
check('hotspot-hover-found', hits.length >= 2, { hits: hits.length, sample: hits.slice(0, 3) });
if (hit) {
  await mkdir('evidence', { recursive: true });
  await page.screenshot({ path: path.resolve('evidence', 'hotspot-hover.png') });
  await page.mouse.click(hit.x, hit.y);
  await page.waitForTimeout(700);
  const selected = await page.evaluate(() => ({
    open: document.getElementById('app').classList.contains('selection-open'),
    name: document.querySelector('#selection dd')?.textContent ?? '',
    rows: [...document.querySelectorAll('#selection dt')].map(node => node.textContent).slice(0, 4),
  }));
  check('hotspot-click-selects-same-device', selected.open && selected.name === hit.name, { tip: hit.name, selected });
  // 浮层跟住状态点：选中后把相机转一下，标签要么跟着走要么收起，不能留在原地。
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 240, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const afterDrag = await page.evaluate(() => {
    const node = document.getElementById('hotspot-tip');
    return { show: node?.dataset.show, transform: node?.style.transform };
  });
  check('hotspot-tip-follows-or-hides', afterDrag.show !== 'true' || afterDrag.transform !== hit.transform, afterDrag);
}

await page.evaluate(() => document.getElementById('app').classList.add('analytics-collapsed'));
await page.click('#alarm-chip');
await page.waitForTimeout(900);
const revealed = await page.evaluate(() => ({
  collapsed: document.getElementById('app').classList.contains('analytics-collapsed'),
  focused: document.activeElement?.id ?? '',
  alarms: document.querySelectorAll('#sim-alarms li').length,
}));
check('alarm-chip-reveals-panel', !revealed.collapsed && revealed.focused === 'sim-alarms' && revealed.alarms > 0, revealed);
await page.screenshot({ path: path.resolve('evidence', 'alarm-chip.png') });
check('no-page-errors', errors.length === 0, errors.slice(0, 3));

await context.close();
const ok = checks.every(item => item.ok);
await writeFile(path.resolve('evidence', 'hotspot-probe.json'), JSON.stringify({ at: new Date().toISOString(), url: base, ok, checks }, null, 2));
console.log(`HOTSPOT_SUMMARY ${ok} (${checks.filter(c => c.ok).length}/${checks.length})`);
process.exit(ok ? 0 : 1);
