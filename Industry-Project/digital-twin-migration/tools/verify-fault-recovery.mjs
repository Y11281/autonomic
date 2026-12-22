import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { paths } from './driver-parity/parity-runner.mjs';

const port = 4180;
const base = `http://127.0.0.1:${port}`;
const checks = [];
const failures = [];
const logs = [];
const expectedNetworkLogs = [];
const serverLogs = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok), detail }); if (!ok) failures.push({ name, detail }); };
let server = null;
async function startServer() {
  // --no-audit：反复重启演练会在台账里堆一大串脚本动作（留存本身由 verify-audit-journal.mjs 证）。
  // --no-state：本门断言的正是「干净起服后的恢复路径」，把上一轮的租约与确认接进来就成了猜历史。
  server = spawn(process.execPath, ['serve.mjs', '--no-auto', '--no-audit', '--no-state', '--port', String(port)], { cwd: path.resolve('viewer'), stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', data => serverLogs.push(String(data)));
  server.stderr.on('data', data => serverLogs.push(String(data)));
  for (let i = 0; i < 200; i++) {
    try {
      const response = await fetch(`${base}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('test server did not start');
}
async function stopServer() {
  if (!server || server.killed) return;
  const child = server;
  server = null;
  child.kill();
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}
async function command(body) {
  const response = await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}

const { chromium } = await import(pathToFileURL(path.resolve('viewer/node_modules/playwright/index.mjs')).href);
let context;
let baselineHeap = null;
let finalHeap = null;
try {
  await startServer();
  context = await chromium.launchPersistentContext(path.resolve('.cdp-fault-recovery'), {
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    viewport: { width: 1366, height: 768 },
    args: ['--disable-extensions', '--no-first-run', '--use-angle=default', '--force-high-performance-gpu'],
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => logs.push({ type: 'pageerror', text: error.message }));
  page.on('console', message => {
    const text = message.text();
    if (/ERR_CONNECTION_(RESET|REFUSED)|409 \(Conflict\)/.test(text)) expectedNetworkLogs.push({ type: 'expected-network', text });
    else if (message.type() === 'error') logs.push({ type: 'console-error', text });
    if (text.includes('Texture marked for update')) logs.push({ type: 'texture-warning', text });
  });
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.twin?.model && window.twin?.dashboard?.getLastFrame?.()?.raw);
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  baselineHeap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);

  await stopServer();
  await page.waitForFunction(() => /断线|陈旧/.test(document.querySelector('#source-mode')?.textContent || ''), null, { timeout: 15000 });
  const offlineClock = await page.evaluate(() => window.twin.dashboard.getLastFrame().clock);
  await page.waitForTimeout(2200);
  const frozenClock = await page.evaluate(() => window.twin.dashboard.getLastFrame().clock);
  check('offline.visible-stale', /断线|陈旧/.test(await page.locator('#source-mode').textContent()), await page.locator('#source-mode').textContent());
  check('offline.no-fake-progress', offlineClock === frozenClock, { offlineClock, frozenClock });
  await startServer();
  await page.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接'), null, { timeout: 20000 });
  check('offline.recovery', (await page.locator('#source-mode').textContent())?.includes('接口驱动'), await page.locator('#source-mode').textContent());

  await stopServer();
  await page.waitForFunction(() => /断线|陈旧/.test(document.querySelector('#source-mode')?.textContent || ''), null, { timeout: 15000 });
  check('restart.visible-disconnect', /断线|陈旧/.test(await page.locator('#source-mode').textContent()), await page.locator('#source-mode').textContent());
  await startServer();
  await page.waitForFunction(() => document.querySelector('#source-link')?.textContent?.includes('已连接') && window.twin.dashboard.getLastFrame().raw?.count === 1053, null, { timeout: 30000 });
  check('restart.recovered-same-contract', (await page.locator('#source-mode').textContent())?.includes('接口驱动') && !(await page.locator('#source-mode').textContent())?.includes('页面内仿真'), await page.locator('#source-mode').textContent());

  const [firstReset, secondReset] = await Promise.all([
    command({ kind: 'reset', clientId: 'fault-reset', requestId: 'fault-reset-1' }),
    command({ kind: 'reset', clientId: 'fault-reset', requestId: 'fault-reset-2' }),
  ]);
  check('reset.race-rejected', (firstReset.body.ok && secondReset.status === 409 && secondReset.body.code === 'RESET_IN_PROGRESS') || (secondReset.body.ok && firstReset.status === 409 && firstReset.body.code === 'RESET_IN_PROGRESS'), { firstReset, secondReset });
  for (let i = 0; i < 100; i++) {
    const health = await (await fetch(`${base}/api/health`)).json();
    if (!health.resetting) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const afterReset = await (await fetch(`${base}/api/health`)).json();
  check('reset.one-new-cycle', afterReset.cycleId === 1 && afterReset.tick === 0 && afterReset.running === false, afterReset);

  const invalid = await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid' });
  check('input.invalid-json', invalid.status === 400 && (await invalid.json()).code === 'INVALID_JSON', invalid.status);
  const oversized = await fetch(`${base}/api/command`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'tag', tag: 'x'.repeat(1_000_100), value: true }) });
  check('input.oversized', oversized.status === 413 && (await oversized.json()).code === 'PAYLOAD_TOO_LARGE', oversized.status);
  const badPath = await fetch(`${base}/%E0%A4%A`);
  check('input.invalid-path', badPath.status === 400, badPath.status);

  await page.waitForTimeout(12000);
  await cdp.send('HeapProfiler.collectGarbage');
  finalHeap = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? null);
  check('memory.bounded-after-recovery', baselineHeap === null || finalHeap === null || finalHeap - baselineHeap < 32 * 1024 * 1024, { baselineHeap, finalHeap, growth: finalHeap - baselineHeap });
  const health = await (await fetch(`${base}/api/health`)).json();
  check('sse.single-client-after-recovery', health.sseClients === 1, health.sseClients);
  check('browser.no-errors-or-texture-warnings', logs.length === 0, logs);
  await page.close();
} finally {
  if (context) await context.close();
  await stopServer();
}
const report = { schema: 'digital-twin/fault-recovery-acceptance@1', generatedAt: new Date().toISOString(), ok: failures.length === 0, checks, failures, logs, expectedNetworkLogs, baselineHeap, finalHeap, serverLogs };
await writeFile('evidence/fault-recovery-acceptance.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures, logs }, null, 2));
process.exitCode = failures.length ? 1 : 0;
