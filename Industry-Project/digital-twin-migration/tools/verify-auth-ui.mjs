// W6a 登录链路浏览器门：顶栏的登录控件必须真能把一个被拒之门外的页面变成可操作的忠实运行时。
//
// 服务端矩阵由 verify-security-baseline.mjs 证明（30 条，纯 HTTP）。这里证明的是另一件事：
// 人点得通点不通 —— 未上锁不许出现登录控件、上锁了不许把 401 说成服务挂了、令牌错要有行内说明、
// 握手成功要重连上帧流、交班收工以后旧 Cookie 必须连 /api/frame 都读不到。
//
// 两条硬约束：
//   · 令牌与端口都由本门临时生成、跑完即删，工程里不留任何可用凭据；
//   · 通过不等于现场已验证：这是环回 + 自签链路上的功能验证，报告的 scope 字段照实写。
// 用法：node tools/verify-auth-ui.mjs
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const servePath = path.join(root, 'viewer', 'serve.mjs');
const { chromium } = await import(pathToFileURL(path.resolve(root, 'viewer/node_modules/playwright/index.mjs')).href);

const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-auth-ui-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' || detail == null ? detail ?? null : JSON.parse(JSON.stringify(detail)) });
  if (!ok) failures.push({ name, detail });
};
const sha256hex = text => createHash('sha256').update(text).digest('hex');

const tokens = {
  viewer: 'gate-ui-viewer-' + randomBytes(8).toString('hex'),
  operator: 'gate-ui-operator-' + randomBytes(8).toString('hex'),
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

function start(port, { auth }) {
  const proc = spawn(process.execPath, [
    // --no-audit：本门的登录/收工是脚本打的，不该混进工程根那份值班台账（审计本身由 verify-audit-journal.mjs 证）。
    servePath, '--no-auto', '--no-audit', '--no-state', '--port', String(port), ...(auth ? ['--auth', authFile] : []),
  ], { cwd: root, env: { ...process.env, TWIN_FIELD_ADDRESSES: path.join(tmp, 'field-addresses.json') } });
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  return { proc, get stderr() { return stderr; }, base: `http://127.0.0.1:${port}` };
}

async function untilUp(base, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.status === 200 || res.status === 401) return true;
    } catch {
      // 还没起来
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

const logs = [];
const benign = [];
// 未登录期间 401 是这条链路的正常产物（探针、SSE、轮询都会吃到），单独记账，不混进 errors。
// 只放行 401 这一类：把 EventSource 之类的字样一并放过，就会连真的流断了都看不见。
const isBenign = text => /401|Unauthorized/i.test(text);
const context = await chromium.launchPersistentContext(path.resolve(root, '.cdp-auth-ui'), {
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

let unlocked = null;
let locked = null;
try {
  // ── 第一条腿：没上锁。默认行为一行都没改，这条腿就是那条红线本身。
  unlocked = start(4185, { auth: false });
  if (!await untilUp(unlocked.base)) throw new Error('未上锁的 serve 没起来：' + unlocked.stderr.slice(0, 400));
  let page = await context.newPage();
  await page.goto(`${unlocked.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0);
  check('unlocked.no-login-offer', await page.locator('#auth-box').isHidden() && await page.locator('#auth-toggle').isHidden(), {
    boxHidden: await page.locator('#auth-box').isHidden(), toggleHidden: await page.locator('#auth-toggle').isHidden(),
  });
  check('unlocked.pill-still-connected', (await page.locator('#source-link').textContent())?.includes('已连接'), await page.locator('#source-link').textContent());
  await page.close();
  unlocked.proc.kill();
  await new Promise(resolve => setTimeout(resolve, 600));

  // ── 第二条腿：上锁。同一个 dist、同一份页面代码，只有服务端多了 --auth。
  locked = start(4186, { auth: true });
  if (!await untilUp(locked.base)) throw new Error('上锁的 serve 没起来：' + locked.stderr.slice(0, 400));
  page = await context.newPage();
  await page.goto(`${locked.base}/?view=control`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.getElementById('auth-toggle')?.hidden);
  check('locked.login-offered', await page.locator('#auth-toggle').isVisible(), await page.locator('#auth-toggle').textContent());

  // 401 不许写成「接口不可达」：文案走错，夜班就会去查一个好好跑着的进程。
  // 胶囊要等内容落定再判：探针、SSE、轮询三条链路都会先后写它，刚出现登录按钮的那一刻读到的是中间态。
  await page.waitForTimeout(2500);
  const pill = await page.evaluate(() => ({
    text: document.getElementById('source-link')?.textContent ?? '',
    title: document.getElementById('source-link')?.title ?? '',
    locked: document.getElementById('source-link')?.classList.contains('locked') === true,
    rows: document.querySelectorAll('#ctl-fleet .ctl-dev').length,
  }));
  check('locked.pill-says-login', pill.locked && pill.text.includes('需要登录') && !pill.text.includes('未连接')
    && /未登录|访问控制/.test(pill.title), pill);
  check('locked.no-data-before-login', pill.rows === 0, pill);

  await page.locator('#auth-toggle').click();
  check('locked.panel-opens', await page.locator('#auth-panel').isVisible() && (await page.locator('#auth-toggle').getAttribute('aria-expanded')) === 'true');

  await page.locator('#auth-submit').click();
  check('auth.empty-token-inline-error', (await page.locator('#auth-error').isVisible()) && (await page.locator('#auth-error').textContent())?.includes('不能为空')
    && await page.locator('#auth-panel').isVisible(), await page.locator('#auth-error').textContent());

  await page.locator('#auth-token').fill('gate-wrong-token');
  await page.locator('#auth-submit').click();
  // 等「一条非空的、正显示着的」错误，而不是等 textContent 里出现某个词：
  // 上一次尝试留下的旧文案还在 DOM 里，只匹配文字就会在握手还没回来时判绿。
  await page.waitForFunction(() => {
    const node = document.getElementById('auth-error');
    return Boolean(node) && node.hidden === false && (node.textContent ?? '').trim().length > 0;
  });
  check('auth.bad-token-denied', (await page.locator('#auth-error').isVisible()) && !(await page.locator('#auth-submit').isDisabled())
    && (await page.locator('#auth-submit').textContent()) === '进入' && await page.locator('#auth-panel').isVisible(), {
    error: await page.locator('#auth-error').textContent(), submit: await page.locator('#auth-submit').textContent(),
  });
  check('auth.bad-token-leaves-locked', (await page.evaluate(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length)) === 0);

  await page.locator('#auth-token').press('Escape');
  check('auth.escape-closes-panel', await page.locator('#auth-panel').isHidden() && (await page.locator('#auth-toggle').getAttribute('aria-expanded')) === 'false');

  // 交接班：先以「值守」（只读）身份进来，确认标签说清了他能做什么。
  await page.locator('#auth-toggle').click();
  await page.locator('#auth-token').fill(tokens.viewer);
  await page.locator('#auth-submit').click();
  await page.waitForFunction(() => (document.getElementById('auth-role')?.textContent ?? '').includes('只读观察'));
  check('session.viewer-label', (await page.locator('#auth-role').isVisible()) && await page.locator('#auth-toggle').isHidden(), await page.locator('#auth-role').textContent());
  const cookies = await context.cookies(locked.base);
  const session = cookies.find(cookie => cookie.name === 'twin_session');
  check('session.cookie-httponly-samesite', Boolean(session) && session.httpOnly === true && /strict/i.test(session.sameSite ?? ''), {
    httpOnly: session?.httpOnly, sameSite: session?.sameSite, valueStoredInPage: await page.evaluate(() => localStorage.getItem('twin_session') ?? null),
  });
  // 令牌不留痕：握完手以后，本地两种存储里都不该再找得到它（会话靠 HttpOnly Cookie，脚本读不到也不该读得到）。
  const stored = await page.evaluate(() => {
    const dump = [];
    for (const store of [localStorage, sessionStorage]) {
      for (let i = 0; i < store.length; i += 1) {
        const key = store.key(i) ?? '';
        dump.push(`${key}=${store.getItem(key)}`);
      }
    }
    return dump.join('|');
  });
  check('session.token-never-persisted', !stored.includes('gate-ui-'), { dump: stored.slice(0, 240) });

  // 收工：界面回到未登录，且被作废的那枚 Cookie 在服务端也读不到东西了（只清 Cookie 不算收工）。
  const staleCookie = session?.value ?? '';
  await page.locator('#auth-signout').click();
  // 收工要整页重载：导航途中旧文档已销毁、getElementById 返回 null，
  // 单写 !el?.hidden 会在半销毁的页面上判成 true（null?.hidden 是 undefined）。等到两个元素都在且状态正确为止。
  await page.waitForFunction(() => {
    const toggle = document.getElementById('auth-toggle');
    const role = document.getElementById('auth-role');
    return Boolean(toggle) && !toggle.hidden && Boolean(role) && role.hidden;
  });
  const signedOut = await page.evaluate(() => ({
    toggleHidden: document.getElementById('auth-toggle')?.hidden,
    roleHidden: document.getElementById('auth-role')?.hidden,
    roleText: document.getElementById('auth-role')?.textContent ?? '',
    errorText: document.getElementById('auth-error')?.textContent ?? '',
  }));
  check('signout.back-to-locked', await page.locator('#auth-toggle').isVisible() && await page.locator('#auth-role').isHidden(), signedOut);
  const afterCookies = (await context.cookies(locked.base)).filter(cookie => cookie.name === 'twin_session' && cookie.value);
  check('signout.cookie-cleared', afterCookies.length === 0, afterCookies);
  const staleRead = await fetch(`${locked.base}/api/frame`, { headers: { Cookie: `twin_session=${staleCookie}` } });
  check('signout.revoked-cookie-denied', staleRead.status === 401, { status: staleRead.status });

  // 换人：值班员登录以后必须真的吃到位姿流——这一步才证明 Cookie 撑起了那条带不了请求头的 SSE。
  await page.locator('#auth-toggle').click();
  await page.locator('#auth-token').fill(tokens.operator);
  await page.locator('#auth-submit').click();
  await page.waitForFunction(() => (document.getElementById('auth-role')?.textContent ?? '').includes('设备操作'));
  check('session.operator-label', await page.locator('#auth-role').isVisible(), await page.locator('#auth-role').textContent());
  await page.waitForFunction(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length > 0, null, { timeout: 60000 });
  const pillAfter = await page.evaluate(() => ({ text: document.getElementById('source-link')?.textContent ?? '', locked: document.getElementById('source-link')?.classList.contains('locked') === true }));
  check('session.frames-after-login', (await page.evaluate(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length)) > 0
    && pillAfter.text.includes('已连接') && !pillAfter.locked, { rows: await page.evaluate(() => document.querySelectorAll('#ctl-fleet .ctl-dev').length), pill: pillAfter });

  // 390 窄屏：上了锁以后，身份与收工按钮必须还在首屏里——交班的人手机上也要能看到自己是谁。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(400);
  const narrow = await page.evaluate(() => {
    const role = document.getElementById('auth-role');
    const out = document.getElementById('auth-signout');
    const box = role?.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
      roleVisible: Boolean(box && box.width > 0 && box.right <= window.innerWidth + 0.5),
      outVisible: Boolean(out && out.getBoundingClientRect().width > 0),
      roleWidth: Math.round(box?.width ?? 0),
    };
  });
  check('auth.narrow-390-session-visible', !narrow.overflow && narrow.roleVisible && narrow.outVisible, narrow);
  await page.setViewportSize({ width: 1366, height: 768 });

  // 作废只针对被撤销的那一枚：换人以后重新签发的 Cookie 必须照常读数，否则「收工」就变成了拉黑这台机器。
  const frameRead = await fetch(`${locked.base}/api/frame`, { headers: { Cookie: `twin_session=${(await context.cookies(locked.base)).find(c => c.name === 'twin_session')?.value ?? ''}` } });
  check('session.reissued-cookie-reads', frameRead.status === 200, { status: frameRead.status });
  await page.close();
} finally {
  await context.close();
  for (const server of [unlocked, locked]) {
    if (server && server.proc.exitCode === null) server.proc.kill();
  }
  await rm(tmp, { recursive: true, force: true });
}

check('auth-ui.no-unexpected-console-errors', logs.length === 0, logs);
const report = {
  schema: 'digital-twin/auth-ui-acceptance@1',
  generatedAt: new Date().toISOString(),
  ok: failures.length === 0,
  scope: 'offline-loopback',
  note: '环回端口 + 本门临时令牌的功能验证；不含现场账号体系、现场证书链与真实网络分段。',
  verifiedBy: { tokens: '本进程随机生成，写入临时文件后即删除', tls: '本门未启用 TLS（由 verify-security-baseline.mjs 的自签腿覆盖）' },
  benignDenials: { count: benign.length, sample: benign.slice(0, 6) },
  checks,
  failures,
  logs,
};
await writeFile(path.join(root, 'evidence/auth-ui-acceptance.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, benign: benign.length, failures, logs }, null, 2));
process.exitCode = failures.length ? 1 : 0;
