// 告警确认界面门（W3）—— 端到端：运行时边界注入的步进异常 → 结构化落账 → 账本 → HTTP → 三个界面 → 值班员确认/撤销。
// 异常由 tools/alarm-drill.mjs 注入在 rt.step 边界（测的是本项目的错误边界与界面，不代表生产里 behavior 真崩过）；
// 除此之外页面吃的每一帧都来自真实 serve.mjs 的真实忠实运行时。
// 用法：node tools/verify-alarm-ui.mjs（自带服务与 headless Chrome，用完即关）。
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
const port = 4185;
const base = `http://127.0.0.1:${port}`;
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failures.push({ name, detail });
};

const hook = pathToFileURL(path.resolve('tools/alarm-drill.mjs')).href;
// --no-audit：演练产生的确认动作不进工程根那份值班台账（审计由 verify-audit-journal.mjs 证）。
// --no-state：本门每次起服都该是「新一班」，接上一轮的确认会把界面断言变成猜历史。
const server = spawn(process.execPath, ['--import', hook, 'serve.mjs', '--no-audit', '--no-state', '--port', String(port)], {
  cwd: path.resolve('viewer'),
  env: { ...process.env, DT_DRILL_STEP_AT: '40' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const serverLog = [];
server.stdout.on('data', d => serverLog.push(String(d)));
server.stderr.on('data', d => serverLog.push(String(d)));

let context;
try {
  let up = false;
  for (let i = 0; i < 250 && !up; i++) {
    try {
      const res = await fetch(`${base}/api/health`);
      up = res.ok;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  check('U0 演练服务已起', up, serverLog.join('').slice(-200));
  if (!up) throw new Error('演练服务未启动');

  context = await chromium.launchPersistentContext(path.resolve('.cdp-alarm-ui'), {
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    viewport: { width: 1600, height: 900 },
    args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(60000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const ackCalls = [];
  page.on('request', request => {
    if (/\/api\/alarms\/(un)?ack$/.test(request.url())) {
      ackCalls.push({ url: request.url(), body: request.postData() ?? '' });
    }
  });

  // ── 驾驶舱：徽标 + 面板 + 审计 ────────────────────────────────────────────
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Number(document.getElementById('alarm-chip-count')?.textContent ?? 0) > 0);
  const chipClass = await page.locator('#alarm-chip').getAttribute('class');
  check('U1 常驻徽标亮起（critical）', /critical/.test(chipClass ?? ''), chipClass);
  check('U2 徽标计数为未确认条数', (await page.locator('#alarm-chip-count').textContent())?.trim() === '1', await page.locator('#alarm-chip-count').textContent());
  // 数据舱折叠态写在 localStorage：盲点一次会在第二轮把面板关掉，所以按当前状态点，点完再确认行真的可见。
  if ((await page.locator('#sheet-toggle').getAttribute('aria-expanded')) !== 'true') await page.click('#sheet-toggle');
  await page.waitForTimeout(900);
  const row = page.locator('#sim-alarms .alarm').first();
  await row.waitFor({ state: 'visible', timeout: 15000 });
  check('U3 面板行来自真实结构化异常', (await row.textContent())?.includes('DT_DRILL'), (await row.textContent())?.slice(0, 120));
  check('U4 面板行标出未确认', (await row.locator('.alarm-state').textContent())?.trim() === '未确认', await row.locator('.alarm-state').textContent());
  await page.click('#alarm-audit-toggle');
  await page.waitForTimeout(400);
  const auditText = (await page.locator('#alarm-audit').textContent()) ?? '';
  check('U5 审计展开后可见新增动作', auditText.includes('新增') && auditText.includes('RUNTIME_STEP_ERROR'), auditText.slice(0, 120));
  check('U6 审计标题带条数', /审计 \d+/.test((await page.locator('#alarm-audit-toggle').textContent()) ?? ''), await page.locator('#alarm-audit-toggle').textContent());

  // ── 控制台：确认（必须署名）与撤销 ────────────────────────────────────────
  await page.goto(`${base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#ctl-alarms .ctl-alarm');
  await page.fill('#ctl-alarm-owner', '');
  const callsBefore = ackCalls.length;
  await page.click('#ctl-alarms .ctl-alarm button');
  await page.waitForTimeout(700);
  check('U7 空署名不发请求（前端先挡）', ackCalls.length === callsBefore, JSON.stringify(ackCalls.slice(callsBefore)));
  const flash = (await page.locator('#ctl-detail-sub').textContent()) ?? '';
  check('U8 空署名给出内联具体提示', flash.includes('署名'), flash);
  check('U9 焦点回到署名输入框', await page.evaluate(() => document.activeElement?.id === 'ctl-alarm-owner'), await page.evaluate(() => document.activeElement?.id ?? ''));

  await page.fill('#ctl-alarm-owner', '值班甲');
  await page.click('#ctl-alarms .ctl-alarm button');
  await page.waitForTimeout(400);
  const ackCall = ackCalls[ackCalls.length - 1];
  check('U10 确认请求带署名 POST 到 /api/alarms/ack', /\/api\/alarms\/ack$/.test(ackCall?.url ?? '') && JSON.parse(ackCall.body).owner === '值班甲', ackCall?.body);
  await page.waitForSelector('#ctl-alarms .ctl-alarm.acked');
  const ackedRow = page.locator('#ctl-alarms .ctl-alarm.acked').first();
  check('U11 行状态换成已确认并显示确认人', ((await ackedRow.locator('small').textContent()) ?? '').includes('值班甲'), await ackedRow.locator('small').textContent());
  check('U12 按钮改为撤销', (await ackedRow.locator('button').textContent())?.trim() === '撤销', await ackedRow.locator('button').textContent());
  await page.click('#ctl-alarm-audit-toggle');
  await page.waitForTimeout(400);
  const ctlAudit = (await page.locator('#ctl-alarm-audit').textContent()) ?? '';
  check('U13 控制台审计可见确认与撤销口径', ctlAudit.includes('确认') && ctlAudit.includes('RUNTIME_STEP_ERROR'), ctlAudit.slice(0, 140));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#ctl-alarms .ctl-alarm.acked');
  check('U14 确认状态由服务端账本持有（刷新后仍在）', true, 'reload 后仍为 acked');
  check('U15 值班员署名本机留存', (await page.inputValue('#ctl-alarm-owner')) === '值班甲', await page.inputValue('#ctl-alarm-owner'));

  await page.click('#ctl-alarms .ctl-alarm.acked button');
  await page.waitForTimeout(400);
  const unackCall = ackCalls[ackCalls.length - 1];
  check('U16 撤销走 /api/alarms/unack', /\/api\/alarms\/unack$/.test(unackCall?.url ?? ''), unackCall?.url);
  await page.waitForSelector('#ctl-alarms .ctl-alarm:not(.acked)');
  check('U17 撤销后重回未确认', await page.locator('#ctl-alarms .ctl-alarm.acked').count() === 0, 'acked rows=' + (await page.locator('#ctl-alarms .ctl-alarm.acked').count()));

  // ── 数据舱墙：只读标注 ────────────────────────────────────────────────────
  await page.goto(`${base}/?view=datawall`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#dw-alarm .dw-alarm-item');
  const wallText = (await page.locator('#dw-alarm .dw-alarm-item').first().textContent()) ?? '';
  check('U18 值班墙同时报在场与未确认', (await page.locator('#dw-alarm-count').textContent())?.includes('未确认'), await page.locator('#dw-alarm-count').textContent());
  check('U19 墙上的行标出确认状态', wallText.includes('未确认') || wallText.includes('已确认'), wallText.slice(0, 120));

  // 服务端侧再对一次账：界面显示的状态必须就是账本里的状态。
  const doc = await (await fetch(`${base}/api/alarms`)).json();
  check('U20 界面动作写进同一份服务端账本', doc.counts.unacked === 1 && doc.counts.acked === 0 && doc.audit.some(a => a.action === 'unack' && a.owner === '值班甲'), JSON.stringify(doc.counts));
  const events = (await (await fetch(`${base}/api/events?limit=12`)).json()).events;
  check('U21 确认动作进事件流', events.some(e => e.level === 'action' && e.text.includes('确认 完成')), JSON.stringify(events.slice(0, 2).map(e => e.level)));
  const health = await (await fetch(`${base}/api/health`)).json();
  check('U22 保护性暂停已生效且进程存活', health.running === false && health.stepErrors === 30 && health.ok === true, JSON.stringify({ running: health.running, stepErrors: health.stepErrors }));
  check('U23 全程无页面脚本错误', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  await page.screenshot({ path: 'evidence/alarm-ui-control.png' });
} catch (error) {
  check('GATE 探针完成', false, error instanceof Error ? error.message : String(error));
} finally {
  if (context) await context.close();
  if (!server.killed) server.kill();
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 4000);
    server.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

await mkdir('evidence', { recursive: true });
await writeFile('evidence/alarm-ui.json', JSON.stringify({ checks, failures, serverLogTail: serverLog.join('').slice(-1500) }, null, 2) + '\n');
console.log(`ALARM_UI_SUMMARY ${failures.length === 0 ? 'true' : 'false'} (${checks.length} 项，失败 ${failures.length} 项)`);
for (const f of failures) console.log('  · ' + f.name + ' → ' + f.detail);
process.exit(failures.length === 0 ? 0 : 1);
