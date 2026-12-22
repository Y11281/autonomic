// W6b 操作审计的浏览器门：服务端记了什么，值班员在界面上就得看见什么，一字不差。
//
// 记账本身由 verify-audit-journal.mjs 证明（27 条，纯 HTTP + 直接读盘）。这一门证的是另一件事：
// 那块面板有没有说实话——读不到时不许显示成「一切正常」，被拒时不许显示成「没人来过」，
// 磁盘写坏时不许把控制面一起拖死，值班员自己敲进去的署名不许变成别人浏览器里的一段代码。
//
// 三条硬约束：
//   · 每一腿的台账都写进本门自己的临时目录，绝不碰工程根 logs/audit 那份值班记录；
//   · 令牌由本门随机生成、跑完即删，工程里不留任何可用凭据；
//   · 通过不等于现场已验证：环回 + 无 TLS 的功能验证，报告 scope 照实写。
// 用法：node tools/verify-audit-ui.mjs
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const servePath = path.join(root, 'viewer', 'serve.mjs');
const { chromium } = await import(pathToFileURL(path.resolve(root, 'viewer/node_modules/playwright/index.mjs')).href);

const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-audit-ui-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' || detail == null ? detail ?? null : JSON.parse(JSON.stringify(detail)) });
  if (!ok) failures.push({ name, detail });
};
const sha256hex = text => createHash('sha256').update(text).digest('hex');

const tokens = {
  viewer: 'gate-audit-ui-viewer-' + randomBytes(8).toString('hex'),
  operator: 'gate-audit-ui-operator-' + randomBytes(8).toString('hex'),
};
const authFile = path.join(tmp, 'auth.json');
await writeFile(authFile, JSON.stringify({
  tokens: [
    { label: '值守', role: 'viewer', tokenSha256: sha256hex(tokens.viewer) },
    { label: '值班员', role: 'operator', tokenSha256: sha256hex(tokens.operator) },
  ],
  sessionTtlSec: 300,
  allowOrigins: [],
}, null, 2));

/** audit: 台账文件路径；noAudit: 关掉留痕。两者必须显式给一个，否则本门会写进工程根那份值班记录。 */
function start(port, { auth = false, audit = null, noAudit = false } = {}) {
  if (!noAudit && !audit) throw new Error('本门的每一腿都要指定台账去向：--audit <临时文件> 或 noAudit');
  const proc = spawn(process.execPath, [
    // --no-auto：起步暂停，门里不追帧率；台账每一腿都显式指向临时目录，值班台账不被脚本污染。
    servePath, '--no-auto', '--no-state', '--port', String(port),
    ...(auth ? ['--auth', authFile] : []),
    ...(noAudit ? ['--no-audit'] : ['--audit', audit]),
  ], { cwd: root, env: { ...process.env, TWIN_FIELD_ADDRESSES: path.join(tmp, 'field-addresses.json') } });
  let stderr = '';
  let stdout = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  proc.stdout.on('data', chunk => { stdout += chunk.toString(); });
  return {
    proc,
    get stderr() { return stderr; },
    get stdout() { return stdout; },
    get dead() { return proc.exitCode !== null; },
    get exit() { return { code: proc.exitCode, signal: proc.signalCode }; },
    base: `http://127.0.0.1:${port}`,
  };
}

async function untilUp(base, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  const seen = [];
  let attempts = 0;
  while (Date.now() < deadline) {
    attempts += 1;
    try {
      // 每次探测自带 3 s 超时：没有它，一个挂住的 fetch 会把整个等待窗口吃光，
      // 报错时只剩下「没起来」三个字，看不出是拒连、慢答还是不回话。
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200 || res.status === 401) return true;
      seen.push(`status=${res.status}`);
    } catch (error) {
      seen.push(error instanceof Error ? error.name : String(error));
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  untilUp.last = { attempts, seen: seen.slice(-3), all: `${new Set(seen).size} 类：${[...new Set(seen)].join('/')}`.slice(0, 200) };
  return false;
}

const servers = [];
const open = async (name, options) => {
  const server = start(options.port, options);
  servers.push(server);
  if (!await untilUp(server.base)) {
    throw new Error(`${name} 的 serve 没起来（port ${options.port}，退出码 ${JSON.stringify(server.exit)}，探测 ${JSON.stringify(untilUp.last ?? null)}）：`
      + `stderr=${server.stderr.slice(-500) || '空'} stdout=${server.stdout.slice(-200) || '空'}`);
  }
  return server;
};
const stop = async server => {
  if (server?.proc.exitCode === null) server.proc.kill();
  await new Promise(resolve => setTimeout(resolve, 700));
};

// 页面里的动作必须由浏览器发出：同源、带 Cookie、走真实的 fetch，才算界面链路验过。
const act = (page, url, init) => page.evaluate(async ([href, options]) => {
  const res = await fetch(href, { credentials: 'same-origin', headers: { 'content-type': 'application/json' }, ...options });
  return { status: res.status, code: (await res.json().catch(() => null))?.code ?? null };
}, [url, init]);

const readRows = page => page.evaluate(() => [...document.querySelectorAll('#ops-list .ops-row:not(.is-skeleton)')].map(node => ({
  ok: node.dataset.ok ?? '',
  role: node.querySelector('.ops-role')?.textContent ?? '',
  roleKind: node.querySelector('.ops-role')?.dataset.role ?? '',
  who: node.querySelector('.ops-head b')?.textContent ?? '',
  path: node.querySelector('.ops-path')?.textContent ?? '',
  res: node.querySelector('.ops-res')?.textContent ?? '',
  resOk: node.querySelector('.ops-res')?.dataset.ok ?? '',
  sum: node.querySelector('.ops-sum')?.textContent ?? '',
  kinds: [...node.querySelectorAll('.ops-chip.kind')].map(chip => chip.textContent ?? ''),
  at: node.querySelector('time')?.getAttribute('datetime') ?? '',
})));

const readChrome = page => page.evaluate(() => ({
  meta: document.getElementById('ops-meta')?.textContent ?? '',
  noticeText: document.getElementById('ops-notice')?.textContent ?? '',
  noticeKind: document.getElementById('ops-notice')?.dataset.kind ?? '',
  noticeHidden: document.getElementById('ops-notice')?.hidden !== false,
  empty: document.querySelector('#ops-list .ctl-empty')?.textContent ?? '',
  injected: document.querySelectorAll('#ops-list img,#ops-list iframe,#ops-list script,#ops-list object,#ops-list embed').length,
}));

const logs = [];
const benign = [];
// 未登录/低权限下的 401、403，以及本门自己打出去的那些注定失败的请求（400/404），都是资源加载层的正常产物。
// 只放行「Failed to load resource + 4xx」这一类：脚本异常、5xx、真的流断了，仍然照旧进 errors。
const isBenign = text => /Failed to load resource.*\b4\d\d\b|401|403|Unauthorized|Forbidden/i.test(text);
const context = await chromium.launchPersistentContext(path.resolve(root, '.cdp-audit-ui'), {
  executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  viewport: { width: 1366, height: 768 },
  args: ['--disable-extensions', '--no-first-run', '--use-angle=default'],
});
context.setDefaultTimeout(60000);
context.on('console', message => {
  if (message.type() !== 'error') return;
  (isBenign(message.text()) ? benign : logs).push(message.text());
});
context.on('weberror', error => {
  (isBenign(error.message()) ? benign : logs).push(error.message());
});

const signin = async (page, token, roleText) => {
  await page.locator('#auth-toggle').click();
  await page.locator('#auth-token').fill(token);
  await page.locator('#auth-submit').click();
  // 握手成功以后界面会整页重载（顶栏要带新 Cookie 重起位姿流）。等到重载过去、身份标签还在，
  // 才算真的登进来了——否则下一个点击会打在正在销毁的文档上。
  const stillIn = text => (document.getElementById('auth-role')?.textContent ?? '').includes(text);
  await page.waitForFunction(stillIn, roleText);
  await page.waitForTimeout(1400);
  await page.waitForFunction(stillIn, roleText);
};

/** 每次重载以后页签都回到「设备详情」，所以审计页签要点开、按钮要真的可见，不能假设它还开着。 */
const openAuditTab = async page => {
  await page.waitForFunction(() => Boolean(document.getElementById('ops-refresh')));
  if (await page.evaluate(() => document.getElementById('ctl-ops')?.hidden !== false)) {
    await page.locator('#ctl-tab-audit').click();
  }
  await page.waitForFunction(() => document.getElementById('ctl-ops')?.hidden === false
    && document.getElementById('ops-refresh')?.offsetParent !== null);
};

let crash = null;
try {
  // ── 第一条腿：没上锁的运行时（默认部署形态），台账开着 ─────────────────────
  const open1 = await open('unlocked', { port: 4187, audit: path.join(tmp, 'ops-unlocked.jsonl') });
  let page = await context.newPage();
  let auditHits = 0;
  page.on('request', request => {
    try {
      if (new URL(request.url()).pathname === '/api/audit') auditHits += 1;
    } catch {
      // 非 http 协议的需求不管
    }
  });
  await page.goto(`${open1.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0);
  await page.locator('#ctl-tab-audit').click();
  await page.waitForFunction(() => document.getElementById('ctl-ops')?.hidden === false);
  check('audit-ui.tab-opens-panel', await page.locator('#ctl-ops').isVisible() && await page.locator('#ctl-detail').isHidden()
    && await page.locator('#ctl-tab-audit').evaluate(node => node.classList.contains('on')), await readChrome(page));

  // 空台账要直说空：这一屏此时一条写操作都没发生，界面不许拿历史记录顶替。
  await page.waitForFunction(() => (document.querySelector('#ops-list .ctl-empty')?.textContent ?? '').includes('还没有写操作'));
  const emptyState = await readChrome(page);
  check('audit-ui.empty-before-first-write', emptyState.noticeHidden && /0 条/.test(emptyState.meta), emptyState);

  await act(page, '/api/command', { method: 'POST', body: JSON.stringify({ kind: 'pause', clientId: 'gate-audit-ui', requestId: 'gate-ui-ok' }) });
  await act(page, '/api/command', { method: 'POST', body: JSON.stringify({ kind: 'takeover', clientId: 'gate-audit-ui' }) });
  // 署名是人填的：中文要原样落回界面，标记语言只许当文字显示。
  await act(page, '/api/alarms/ack', { method: 'POST', body: JSON.stringify({ id: 'gate-alarm', owner: '张<img src=x onerror=1>工' }) });
  await page.evaluate(() => fetch('/api/nope-for-gate', { credentials: 'same-origin' }));
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => document.querySelectorAll('#ops-list .ops-row:not(.is-skeleton)').length >= 4);
  const rows = await readRows(page);

  const okRow = rows.find(row => row.path === 'POST /api/command' && row.res.startsWith('200'));
  check('audit-ui.success-row-fields', Boolean(okRow) && okRow.who === 'anonymous' && okRow.role === '未认人' && okRow.roleKind === 'none'
    && okRow.kinds.includes('pause') && okRow.resOk === 'true' && /^\d{4}-\d{2}-\d{2}T/.test(okRow.at), okRow ?? null);

  const denialRows = rows.filter(row => row.resOk === 'false');
  const probe = rows.find(row => row.path === 'GET /api/nope-for-gate');
  check('audit-ui.denials-marked-and-probe-visible', denialRows.length >= 2 && Boolean(probe) && /^404/.test(probe.res) && probe.resOk === 'false', {
    denials: denialRows.map(row => `${row.path} ${row.res}`), probe: probe?.res ?? null,
  });

  const markupRow = rows.find(row => row.sum.includes('onerror=1'));
  check('audit-ui.actor-text-never-becomes-markup', Boolean(markupRow) && markupRow.sum.includes('张<img src=x onerror=1>工')
    && (await readChrome(page)).injected === 0 && rows.some(row => row.sum.includes('确认告警')), {
    sum: markupRow?.sum ?? null, injected: (await readChrome(page)).injected,
  });

  check('audit-ui.rows-newest-first', rows[0]?.path === 'GET /api/nope-for-gate' && rows[0].at >= rows[rows.length - 1].at, {
    first: rows[0]?.path ?? null, last: rows[rows.length - 1]?.path ?? null,
  });

  // 过滤：勾上以后一条被接受的都不许留下，被拒与被探的一条都不能少。
  await page.locator('#ops-denied-only').check();
  await page.waitForFunction(() => [...document.querySelectorAll('#ops-list .ops-row')].every(node => node.dataset.ok === 'false'));
  const filtered = await readRows(page);
  check('audit-ui.filter-keeps-only-denials', filtered.length >= 3 && filtered.every(row => row.resOk === 'false') && (await readChrome(page)).meta.includes('已过滤'), {
    shown: filtered.map(row => `${row.path} ${row.res}`), meta: (await readChrome(page)).meta,
  });
  await page.locator('#ops-denied-only').uncheck();
  await page.waitForFunction(() => [...document.querySelectorAll('#ops-list .ops-row')].some(node => node.dataset.ok === 'true'));

  // 界面显示的条数必须等于盘上的行数：面板只是台账的镜子，不是它自己攒的一份故事。
  const rawLedger = (await readFile(path.join(tmp, 'ops-unlocked.jsonl'), 'utf8')).split('\n').filter(Boolean);
  const uiRows = await readRows(page);
  check('audit-ui.panel-mirrors-file', uiRows.length === rawLedger.length && uiRows.length >= 4, { file: rawLedger.length, ui: uiRows.length });

  // 被人动过的行不许静默丢弃：数得出来的读不动，也要在屏幕上说得出。
  await appendFile(path.join(tmp, 'ops-unlocked.jsonl'), '这不是 JSON\n');
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => /读不动/.test(document.getElementById('ops-notice')?.textContent ?? ''));
  const corrupt = await readChrome(page);
  check('audit-ui.unreadable-line-noticed', corrupt.noticeKind === 'warn' && /1 行读不动/.test(corrupt.noticeText), corrupt);

  // 页签藏起来就不许再轮询：台账不需要 0.2 秒的实时性，笔记本的电池需要。
  await page.locator('#ctl-tab-detail').click();
  const hitsBefore = auditHits;
  await page.waitForTimeout(6800);
  check('audit-ui.polling-stops-when-hidden', auditHits === hitsBefore, { before: hitsBefore, after: auditHits });
  await page.locator('#ctl-tab-audit').click();
  await page.waitForTimeout(300);
  check('audit-ui.polling-resumes-on-tab', auditHits > hitsBefore, { before: hitsBefore, after: auditHits });

  // 390 窄屏：过滤框、刷新、行内字段都不许被挤出横向滚动。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const narrow = await page.evaluate(() => {
    const host = document.getElementById('ctl-ops');
    const box = node => {
      const rect = node?.getBoundingClientRect();
      return Boolean(rect && rect.width > 0);
    };
    return {
      hostOverflow: host ? host.scrollWidth > host.clientWidth + 1 : null,
      docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      filter: box(document.getElementById('ops-denied-only')),
      refresh: box(document.getElementById('ops-refresh')),
      rows: document.querySelectorAll('#ops-list .ops-row').length,
    };
  });
  check('audit-ui.narrow-390-no-overflow', !narrow.hostOverflow && !narrow.docOverflow && narrow.filter && narrow.refresh && narrow.rows > 0, narrow);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.close();
  await stop(open1);

  // ── 第二条腿：上锁的运行时。登录前后各看见什么，与角色挡不挡得住，都得说实话。
  const locked = await open('locked', { port: 4188, auth: true, audit: path.join(tmp, 'ops-locked.jsonl') });
  page = await context.newPage();
  await page.goto(`${locked.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.getElementById('auth-toggle')?.hidden);
  await openAuditTab(page);
  await page.waitForFunction(() => /需要登录/.test(document.getElementById('ops-notice')?.textContent ?? ''));
  const lockedChrome = await readChrome(page);
  check('audit-ui.locked-asks-login', lockedChrome.noticeKind === 'bad' && /需要登录/.test(lockedChrome.noticeText) && lockedChrome.meta.includes('读不到'), lockedChrome);
  check('audit-ui.locked-hides-rows', (await readRows(page)).length === 0, await readChrome(page));

  await signin(page, tokens.viewer, '只读观察');
  await openAuditTab(page);
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => /最少要设备操作角色/.test(document.getElementById('ops-notice')?.textContent ?? ''));
  check('audit-ui.viewer-denied-403', (await readChrome(page)).noticeKind === 'bad' && (await readRows(page)).length === 0, await readChrome(page));

  // 挡台账这件事本身也在台账里：值守被拒的每一次都要留得下来，否则「没人来过」就成了默认叙事。
  await page.locator('#auth-signout').click();
  await page.waitForFunction(() => {
    const toggle = document.getElementById('auth-toggle');
    const role = document.getElementById('auth-role');
    return Boolean(toggle) && !toggle.hidden && Boolean(role) && role.hidden;
  });
  await signin(page, tokens.operator, '设备操作');
  await openAuditTab(page);
  await page.waitForFunction(() => document.querySelectorAll('#ops-list .ops-row:not(.is-skeleton)').length > 0, null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#ops-list .ops-row:not(.is-skeleton)').length > 0, null, { timeout: 60000 });
  const operatorRows = await readRows(page);
  const selfDenial = operatorRows.find(row => row.path === 'GET /api/audit' && /^403/.test(row.res));
  check('audit-ui.denial-of-ledger-is-ledgered', Boolean(selfDenial) && selfDenial.who === '值守' && selfDenial.role === '只读观察', selfDenial ?? null);
  check('audit-ui.session-rows-name-the-role', operatorRows.some(row => row.who === '值班员' && row.role === '设备操作' && row.path === 'POST /api/session'), {
    sample: operatorRows.slice(0, 6).map(row => `${row.who}/${row.role}/${row.path}/${row.res}`),
  });
  const cleanLocked = await readChrome(page);
  check('audit-ui.operator-notice-clear', cleanLocked.noticeHidden, cleanLocked);
  await page.close();
  await stop(locked);

  // ── 第三条腿：--no-audit。只关留痕，不动控制面。
  const blind = await open('no-audit', { port: 4189, noAudit: true });
  page = await context.newPage();
  await page.goto(`${blind.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0);
  await page.locator('#ctl-tab-audit').click();
  await page.waitForFunction(() => /没开台账/.test(document.getElementById('ops-notice')?.textContent ?? ''));
  const blindChrome = await readChrome(page);
  check('audit-ui.disabled-notice', blindChrome.noticeKind === 'warn' && /--no-audit/.test(blindChrome.noticeText), blindChrome);
  check('audit-ui.disabled-empty-copy', /没开台账/.test(blindChrome.empty), blindChrome);
  await page.close();
  await stop(blind);

  // ── 第四条腿：台账写不进盘（路径指向一个目录）。控制面不许跟着一起倒。
  // 端口避开 4190：Node 24 的 fetch 把 4190 判成 undici「bad port」，探测会以 cause=bad port 一直失败，
  // 看起来像服务没起来，其实是门自己连不上——换端口，不要去改门里的判定。
  const brokenDir = path.join(tmp, 'ledger-is-a-dir');
  await mkdir(brokenDir, { recursive: true });
  const broken = await open('broken-disk', { port: 4196, audit: brokenDir });
  page = await context.newPage();
  await page.goto(`${broken.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0);
  await openAuditTab(page);
  // 得先有一条「本该记账」的写操作，坏盘才看得出来：读台账是 GET，本来就不入账。
  const written = await act(page, '/api/command', { method: 'POST', body: JSON.stringify({ kind: 'pause', clientId: 'gate-broken' }) });
  await page.locator('#ops-refresh').click();
  await page.waitForFunction(() => /没能写进盘/.test(document.getElementById('ops-notice')?.textContent ?? ''));
  const brokenChrome = await readChrome(page);
  check('audit-ui.write-error-admitted', written.status === 200 && brokenChrome.noticeKind === 'warn' && /无据可查/.test(brokenChrome.noticeText), { written, ...brokenChrome });
  const stillServing = await page.evaluate(async () => {
    const health = await fetch('/api/health', { credentials: 'same-origin' });
    const frame = await fetch('/api/frame', { credentials: 'same-origin' });
    return { health: health.status, frame: frame.status, rows: document.querySelectorAll('#ctl-fleet .ctl-dev').length };
  });
  check('audit-ui.broken-disk-keeps-control-alive', stillServing.health === 200 && stillServing.frame === 200 && stillServing.rows > 0, stillServing);
  await page.close();
  await stop(broken);
} catch (error) {
  // 半途崩掉也要出报告：一门「跑挂了」的门如果留下零证据，下一轮就没人知道它验到哪一步。
  crash = error instanceof Error ? `${error.message}\n${error.stack ?? ''}`.slice(0, 1500) : String(error);
} finally {
  await context.close();
  for (const server of servers) {
    if (server?.proc.exitCode === null) server.proc.kill();
  }
  await rm(tmp, { recursive: true, force: true });
}

check('audit-ui.gate-ran-to-the-end', !crash, crash);
check('audit-ui.no-unexpected-console-errors', logs.length === 0, logs);
const report = {
  schema: 'digital-twin/audit-ui-acceptance@1',
  generatedAt: new Date().toISOString(),
  ok: failures.length === 0,
  crashed: crash,
  scope: 'offline-loopback',
  note: '环回端口 + 本门临时令牌与临时台账的界面功能验证；不含现场账号体系、现场磁盘配额与真实断电，也不证明现场台账已外送。',
  verifiedBy: {
    ledger: '每一腿各写本门临时目录里的 jsonl，跑完随临时目录删除；工程根 logs/audit 不被本门写入',
    tokens: '本进程随机生成，写入临时文件后即删除',
    tls: '本门未启用 TLS（由 verify-security-baseline.mjs 的自签腿覆盖）',
  },
  benignDenials: { count: benign.length, sample: benign.slice(0, 6) },
  checks,
  failures,
  logs,
};
await writeFile(path.join(root, 'evidence/audit-ui-acceptance.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, benign: benign.length, failures, logs, crashed: crash }, null, 2));
process.exitCode = failures.length ? 1 : 0;
