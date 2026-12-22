import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const context = await chromium.launchPersistentContext(path.resolve('.cdp-industrial-interactions'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1366, height: 768 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
});
const checks = [];
const failures = [];
const logs = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); if (!ok) failures.push({ name, detail }); };
const post = async body => (await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
const health = async () => (await fetch(`${base}/api/health`)).json();
const watch = target => {
  target.setDefaultTimeout(120000);
  target.on('pageerror', error => logs.push(error.message));
  target.on('console', message => { if (message.type() === 'error') logs.push(message.text()); });
};
let page = context.pages()[0] ?? await context.newPage();
watch(page);

try {
  const before = await health();
  await post({ kind: 'pause' });
  // 数据舱默认收起是新的首屏契约；清掉历史偏好，保证每次跑的是同一条初始路径。
  await page.addInitScript(() => { try { localStorage.removeItem('dt.overview.analyticsCollapsed'); } catch { /* 忽略 */ } });
  await page.goto(`${base}/?view=overview`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.twin?.model && window.twin?.dashboard?.getLastFrame?.()?.raw);
  await page.locator('#instances-tab').focus();
  await page.keyboard.press('ArrowRight');
  check('keyboard.model-tab', await page.locator('#models-tab').getAttribute('aria-selected') === 'true');
  await page.keyboard.press('ArrowRight');
  check('keyboard.drive-tab', await page.locator('#drive-tab').getAttribute('aria-selected') === 'true');

  // 数据舱改为按需展开（首屏把画面让给三维产线）：先验证默认收起，再开舱断言舱内交互。
  // 下面的行为断言（速度行键盘选中、分类 chip 筛选、Esc 清除）本身一个都没放松。
  check('sheet.collapsed-by-default', await page.locator('#sheet-toggle').getAttribute('aria-expanded') === 'false');
  await page.keyboard.press('c');
  await page.waitForFunction(() => !document.getElementById('app')?.classList.contains('analytics-collapsed'));
  check('sheet.keyboard-open', await page.locator('#analytics').isVisible());

  const speed = page.locator('#speed-bars .speed-row').first();
  const speedName = await speed.locator('span').textContent();
  await speed.focus();
  await page.keyboard.press('Enter');
  check('keyboard.speed-device-pick', (await page.locator('#selection').textContent())?.includes(speedName || ''), { speedName, selection: await page.locator('#selection').textContent() });

  const chip = page.locator('#hierarchy .chip').first();
  await chip.click();
  check('filter.applied', await page.locator('#filter-banner').isVisible());
  await page.locator('#resource-list button').first().focus();
  await page.keyboard.press('Escape');
  check('filter.escape-clears', !(await page.locator('#filter-banner').isVisible()));

  await page.locator('[data-action="resume"]').click();
  await page.waitForFunction(() => window.twin.dashboard.getLastFrame().state.running === true);
  check('command.resume', (await health()).running === true, await page.locator('#console-note').textContent());
  await page.locator('[data-action="pause"]').click();
  await page.waitForFunction(() => window.twin.dashboard.getLastFrame().state.running === false);
  check('command.pause-feedback', (await page.locator('#console-note').getAttribute('data-result')) === 'accepted', await page.locator('#console-note').textContent());
  const clock = (await health()).clock;
  await page.locator('[data-action="step"]').click();
  await page.waitForFunction(clock => window.twin.dashboard.getLastFrame().clock >= clock + 0.49, clock);
  check('command.single-step', (await health()).clock >= clock + 0.49 && (await health()).running === false, { before: clock, after: (await health()).clock });
  await page.locator('[data-action="reset"]').click();
  await page.waitForFunction(cycle => window.twin.dashboard.getLastFrame().cycleId === cycle + 1 && window.twin.dashboard.getLastFrame().tick === 0, before.cycleId);
  check('command.reset-new-cycle', (await health()).cycleId === before.cycleId + 1 && (await health()).tick === 0, await health());
  await page.close();
  page = await context.newPage();
  watch(page);

  await page.goto(`${base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0);
  await page.locator('#ctl-search').fill('Palletizer');
  check('control.search', (await page.locator('#ctl-fleet-count').textContent())?.trim().startsWith('1 /'), await page.locator('#ctl-fleet-count').textContent());
  await page.locator('#ctl-fleet .ctl-dev[data-instance-id="pt_160"]').click();
  check('control.device-detail', (await page.locator('#ctl-detail-title').textContent())?.includes('Palletizer'), await page.locator('#ctl-detail-title').textContent());
  await page.locator('#ctl-tab-proto').click();
  // 地址表面板是点开页签才拉 /api/protocol/status 的：首帧 meta 还是「—」，上一版拿 textContent.includes('0') 断言，
  // 于是同一条门在快机器过、慢机器红——判的是时序而不是事实。先等内容到齐，再逐字核"空表且未臆造地址"。
  await page.waitForFunction(() => /\d+ 条绑定/.test(document.querySelector('#proto-meta')?.textContent ?? ''));
  const proto = await page.evaluate(() => ({
    empty: document.querySelector('#proto-empty')?.hidden !== true,
    emptyText: document.querySelector('#proto-empty')?.textContent ?? '',
    meta: document.querySelector('#proto-meta')?.textContent ?? '',
    rows: document.querySelectorAll('#proto-rows tr').length,
    writeThrough: document.querySelector('#proto-wt')?.checked === true,
    verifiedBadges: document.querySelectorAll('#proto-rows .badge.ok').length,
  }));
  check('control.protocol-empty-unverified', (await page.locator('#ctl-proto').isVisible()) && proto.empty
    && proto.rows === 0 && proto.verifiedBadges === 0 && proto.meta.startsWith('0 条绑定') && proto.meta.includes('写通=关')
    && proto.writeThrough === false && proto.emptyText.includes('禁止猜测地址'), proto);
  await page.locator('[data-cmd="pause"]').click();
  await page.waitForTimeout(300);
  check('control.command-feedback', (await page.locator('#ctl-detail-sub').textContent())?.includes('暂停'), await page.locator('#ctl-detail-sub').textContent());
  check('control.clock-sync', (await page.locator('#ctl-k-clock').textContent()) === '0.0', await page.locator('#ctl-k-clock').textContent());
  await page.close();
  page = await context.newPage();
  watch(page);

  await page.goto(`${base}/?view=datawall`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'));
  check('datawall.clock-sync', (await page.locator('#dw-s-clock').textContent()) === '0.0', await page.locator('#dw-s-clock').textContent());
  check('datawall.source-quality', (await page.locator('#dw-foot').getAttribute('data-quality')) === 'live', await page.locator('#dw-foot').textContent());
  await page.close();
  page = await context.newPage();
  watch(page);

  await page.goto(`${base}/?view=walk`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.querySelector('#walk-enter')?.disabled && document.querySelector('#source-link')?.textContent?.includes('已连接'));
  await page.locator('#walk-enter').focus();
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1200);
  check('walk.keyboard-enter', (await page.locator('#walk-gate').isHidden()) || (await page.locator('#wh-look').textContent()) !== '待进入', { gateHidden: await page.locator('#walk-gate').isHidden(), look: await page.locator('#wh-look').textContent() });
  check('walk.clock-sync', (await page.locator('#wh-clock').textContent())?.startsWith('0.0'), await page.locator('#wh-clock').textContent());
  await page.keyboard.press('Escape');
  await page.close();
  page = await context.newPage();
  watch(page);
} finally {
  await context.close();
}
check('interactions.no-console-errors', logs.length === 0, logs);
const report = { schema: 'digital-twin/industrial-interaction-acceptance@1', generatedAt: new Date().toISOString(), ok: failures.length === 0, checks, failures, logs };
await writeFile('evidence/industrial-interaction-acceptance.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures, logs }, null, 2));
process.exitCode = failures.length ? 1 : 0;
