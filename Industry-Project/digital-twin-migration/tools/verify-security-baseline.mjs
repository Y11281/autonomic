// W6 安全基线离线门：鉴权角色、会话与跨站、地址表脱敏、非环回绑定守卫、TLS 一次测完。
//
// 两条硬约束写在代码里：
//   · 地址表指向临时文件（TWIN_FIELD_ADDRESSES），测完即删——绝不在工程里留一条编造的现场地址；
//   · 通过不等于现场已验证：TLS 用的是自签证书、令牌是本进程临时生成的，报告的 verifiedBy 逐条写清来源。
// 用法：node tools/verify-security-baseline.mjs
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import https from 'node:https';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const servePath = path.join(root, 'viewer', 'serve.mjs');
const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-security-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' ? detail : JSON.parse(JSON.stringify(detail ?? null)) });
  if (!ok) failures.push({ name, detail });
};
const sha256hex = text => createHash('sha256').update(text).digest('hex');

const tokens = {
  viewer: 'gate-viewer-' + randomBytes(8).toString('hex'),
  operator: 'gate-operator-' + randomBytes(8).toString('hex'),
  engineer: 'gate-engineer-' + randomBytes(8).toString('hex'),
};
const authFile = path.join(tmp, 'auth.json');
const addressFile = path.join(tmp, 'field-addresses.json');
const SECRET = 'S3cr3t-Passw0rd-Should-Never-Echo';
await writeFile(authFile, JSON.stringify({
  // viewer 只能看；operator 能停/启/步进与确认告警；takeover 与现场写要 engineer。
  // engineer 那一条走 tokenRef：明文只在环境变量里，文件里只有 env: 引用。
  tokens: [
    { label: '值守', role: 'viewer', tokenSha256: sha256hex(tokens.viewer) },
    { label: '值班员', role: 'operator', tokenSha256: sha256hex(tokens.operator) },
    { label: '现场工程师', role: 'engineer', tokenRef: 'env:TWIN_GATE_ENGINEER_TOKEN' },
  ],
  sessionTtlSec: 60,
  allowOrigins: [],
}, null, 2));

/** 起一个只属于本门的 serve；authOn=false 用来证明默认行为没被改动。 */
function start(port, { auth = true, extraArgs = [], env = {} } = {}) {
  const proc = spawn(process.execPath, [
    // --no-audit：门里的脚本流量不进工程根那份值班台账（审计由 verify-audit-journal.mjs 单独证）。
    // --no-state：本门多条腿反复起停同一批端口，把上一腿的租约接到这一腿就成了假的「谁持有控制权」。
    servePath, '--no-auto', '--no-audit', '--no-state', '--port', String(port),
    ...(auth ? ['--auth', authFile] : []), ...extraArgs,
  ], { cwd: root, env: { ...process.env, TWIN_FIELD_ADDRESSES: addressFile, TWIN_GATE_ENGINEER_TOKEN: tokens.engineer, ...env } });
  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  const done = new Promise(resolve => proc.on('exit', code => resolve({ code, stderr })));
  return { proc, done, get stderr() { return stderr; }, base: `http://127.0.0.1:${port}` };
}

async function untilUp(base, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.status === 200 || res.status === 401) return true;
    } catch {
      // 还没起来
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  return false;
}

const call = async (base, { method = 'GET', pathname = '/api/health', token, cookie, body, headers = {} } = {}) => {
  const res = await fetch(base + pathname, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }).catch(error => ({ status: 0, error: String(error), headers: new Headers(), json: async () => ({}) , text: async () => '' }));
  const text = typeof res.text === 'function' ? await res.text() : '';
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed, raw: text, setCookie: res.headers?.get?.('set-cookie') };
};

let server = null;
let tlsServer = null;
try {
  // ── 1) 默认行为没被动过：不开 --auth 时环回匿名照旧可用（各门与本地开发依赖这一点）──
  const openServer = start(4181, { auth: false });
  const openUp = await untilUp(openServer.base);
  const openHealth = await call(openServer.base, { pathname: '/api/health' });
  check('baseline.anonymous-loopback-still-works', openUp && openHealth.status === 200 && openHealth.body?.ok === true, { status: openHealth.status });
  openServer.proc.kill();
  await openServer.done;

  // ── 2) 非环回绑定守卫：没鉴权就拒绝启动，且是在 listen 之前拒（不是起来后再拦）──
  const guard = start(4182, { auth: false, extraArgs: ['--host', '10.255.255.1'] });
  const guardResult = await guard.done.catch(() => ({ code: null, stderr: guard.stderr }));
  check('guard.refuses-non-loopback-without-auth', /拒绝启动/.test(guardResult.stderr) && guardResult.code === 2, { code: guardResult.code, tail: guardResult.stderr.slice(-300) });
  // 显式放行时守卫必须让路：随后因这个地址本来就不可绑定而失败，那是预期的下一步，不是守卫拦的。
  const allowed = start(4183, { auth: false, extraArgs: ['--host', '10.255.255.1', '--allow-unauthenticated-lan'] });
  const allowedResult = await allowed.done.catch(() => ({ code: null, stderr: allowed.stderr }));
  check('guard.explicit-override-passes-the-gate', !/拒绝启动/.test(allowedResult.stderr) && !/EADDRINUSE/.test(allowedResult.stderr), { code: allowedResult.code, tail: allowedResult.stderr.slice(-200) });
  // 有鉴权的非环回绑定是允许的部署形态（现场大屏就在别的机器上），不能一并拦掉。
  const lanWithAuth = start(4184, { extraArgs: ['--host', '10.255.255.1'] });
  const lanResult = await lanWithAuth.done.catch(() => ({ code: null, stderr: lanWithAuth.stderr }));
  check('guard.non-loopback-with-auth-allowed', !/拒绝启动/.test(lanResult.stderr), { code: lanResult.code, tail: lanResult.stderr.slice(-160) });

  // ── 3) 鉴权主路径 ──────────────────────────────────────────────────────────
  server = start(4179);
  const up = await untilUp(server.base);
  const anon = await call(server.base, { pathname: '/api/health' });
  check('auth.up-and-anonymous-denied', up && anon.status === 401 && anon.body?.code === 'AUTH_REQUIRED', { status: anon.status, body: anon.body });
  const bad = await call(server.base, { method: 'POST', pathname: '/api/session', token: 'wrong-token' });
  check('auth.bad-token-same-code-as-missing', bad.status === 401 && bad.body?.code === 'AUTH_REQUIRED', { status: bad.status, body: bad.body });
  const handshake = await call(server.base, { method: 'POST', pathname: '/api/session', token: tokens.viewer });
  const cookieLine = String(handshake.setCookie ?? '');
  check('auth.session-handshake', handshake.status === 200 && handshake.body?.role === 'viewer' && cookieLine.includes('twin_session=')
    && cookieLine.includes('HttpOnly') && cookieLine.includes('SameSite=Strict'), { status: handshake.status, body: handshake.body, cookie: cookieLine });
  const cookie = cookieLine.split(';')[0];
  const cookieRead = await call(server.base, { pathname: '/api/health', cookie });
  check('auth.cookie-reads-state', cookieRead.status === 200 && cookieRead.body?.schema === 'digital-twin/sim-api@2', { status: cookieRead.status });

  // EventSource 带不了自定义头，所以会话必须对 SSE 生效，否则整套握手只是摆设。
  const sse = await fetch(server.base + '/api/stream', { headers: { Cookie: cookie } })
    .then(async response => {
      const reader = response.body?.getReader();
      const first = reader ? new TextDecoder().decode((await reader.read()).value ?? new Uint8Array()) : '';
      if (reader) await reader.cancel().catch(() => null);
      return { status: response.status, type: response.headers.get('content-type'), first };
    })
    .catch(error => ({ status: 0, error: String(error) }));
  const sseAnon = await fetch(server.base + '/api/stream').then(res => ({ status: res.status })).catch(() => ({ status: 0 }));
  check('auth.sse-session-authorized', sse.status === 200 && String(sse.type).includes('text/event-stream') && sse.first.includes('event: hello'), { status: sse.status, type: sse.type, head: String(sse.first).slice(0, 120) });
  check('auth.sse-anonymous-denied', sseAnon.status === 401, sseAnon);

  // ── 4) 角色矩阵：写、抢权、批量降级、敏感读 ──────────────────────────────────
  const viewerPause = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.viewer, body: { kind: 'pause' } });
  check('rbac.viewer-cannot-write', viewerPause.status === 403 && viewerPause.body?.code === 'ROLE_DENIED', { status: viewerPause.status, body: viewerPause.body });
  const operatorPause = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'pause' } });
  check('rbac.operator-can-pause', operatorPause.status === 200 && operatorPause.body?.ok === true, { status: operatorPause.status, message: operatorPause.body?.message });
  const operatorTakeover = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'takeover', clientId: 'op-1', reason: '交接' } });
  check('rbac.takeover-needs-engineer', operatorTakeover.status === 403 && operatorTakeover.body?.required === 'engineer', { status: operatorTakeover.status, body: operatorTakeover.body });
  const operatorClaim = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'claim', clientId: 'op-1' } });
  check('rbac.operator-can-claim', operatorClaim.status === 200 && operatorClaim.body?.ok === true, { status: operatorClaim.status, body: operatorClaim.body?.message });
  await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'release', clientId: 'op-1' } });
  // 批量里混一条 engineer 级命令，整批就得 engineer——否则角色门槛可以靠打包绕过。
  const batchEscape = await call(server.base, { method: 'POST', pathname: '/api/batch', token: tokens.operator, body: { commands: [{ kind: 'pause' }, { kind: 'takeover', clientId: 'x', reason: 'y' }] } });
  check('rbac.batch-cannot-downgrade', batchEscape.status === 403 && batchEscape.body?.required === 'engineer', { status: batchEscape.status, body: batchEscape.body });
  const engineerBatch = await call(server.base, { method: 'POST', pathname: '/api/batch', token: tokens.engineer, body: { commands: [{ kind: 'pause' }] } });
  check('rbac.engineer-batch-ok', engineerBatch.status === 200 && engineerBatch.body?.ok === true, { status: engineerBatch.status, body: engineerBatch.body?.mode ?? engineerBatch.body?.message });
  const viewerConfig = await call(server.base, { pathname: '/api/protocol/config', token: tokens.viewer });
  check('rbac.address-table-not-for-viewer', viewerConfig.status === 403, { status: viewerConfig.status, body: viewerConfig.body });
  const operatorConfigRead = await call(server.base, { pathname: '/api/protocol/config', token: tokens.operator });
  check('rbac.operator-reads-address-table', operatorConfigRead.status === 200, { status: operatorConfigRead.status });
  const operatorConfigWrite = await call(server.base, { method: 'POST', pathname: '/api/protocol/config', token: tokens.operator, body: { schema: 'digital-twin/field-addresses@1', writeThrough: false, bindings: [] } });
  check('rbac.address-table-write-needs-engineer', operatorConfigWrite.status === 403 && operatorConfigWrite.body?.required === 'engineer', { status: operatorConfigWrite.status });

  // ── 5) 跨站：浏览器换了来源或 Sec-Fetch-Site 一律拒 ─────────────────────────
  const crossOrigin = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'pause' }, headers: { Origin: 'http://evil.example' } });
  check('csrf.cross-origin-write-denied', crossOrigin.status === 403 && crossOrigin.body?.code === 'ORIGIN_DENIED', { status: crossOrigin.status, body: crossOrigin.body });
  const crossSite = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'pause' }, headers: { 'Sec-Fetch-Site': 'cross-site', Origin: server.base } });
  check('csrf.sec-fetch-cross-site-denied', crossSite.status === 403 && crossSite.body?.code === 'ORIGIN_DENIED', { status: crossSite.status });
  const sameOrigin = await call(server.base, { method: 'POST', pathname: '/api/command', token: tokens.operator, body: { kind: 'pause' }, headers: { Origin: server.base } });
  check('csrf.same-origin-allowed', sameOrigin.status === 200, { status: sameOrigin.status });

  // ── 6) 地址表脱敏：凭据不许回显，遮罩值不许存回去 ───────────────────────────
  const binding = {
    id: 'gate-probe', tag: 'GateProbe', protocol: 'opcua', endpoint: `opc.tcp://svc:${SECRET}@10.0.0.9:4840`,
    address: 'ns=2;s=Gate', dataType: 'bool', direction: 'read', password: SECRET, note: '门内临时条目',
  };
  const saved = await call(server.base, { method: 'POST', pathname: '/api/protocol/config', token: tokens.engineer, body: { schema: 'digital-twin/field-addresses@1', writeThrough: false, bindings: [binding] } });
  const configEcho = await call(server.base, { pathname: '/api/protocol/config', token: tokens.engineer });
  const statusEcho = await call(server.base, { pathname: '/api/protocol/status', token: tokens.operator });
  check('redact.save-accepted', saved.status === 200 && saved.body?.ok === true, { status: saved.status, message: saved.body?.message });
  check('redact.secret-never-echoed', !configEcho.raw.includes(SECRET) && !statusEcho.raw.includes(SECRET)
    && configEcho.raw.includes('***') && statusEcho.raw.includes('***'), {
    config: configEcho.raw.slice(0, 240), statusHasSecret: statusEcho.raw.includes(SECRET),
  });
  const maskedEcho = configEcho.body?.bindings?.[0] ?? {};
  const resubmit = await call(server.base, { method: 'POST', pathname: '/api/protocol/config', token: tokens.engineer, body: { schema: 'digital-twin/field-addresses@1', writeThrough: false, bindings: [maskedEcho] } });
  check('redact.masked-resubmit-rejected', resubmit.status === 400 && resubmit.body?.code === 'MASKED_VALUE', { status: resubmit.status, body: resubmit.body });
  const afterResubmit = await call(server.base, { pathname: '/api/protocol/config', token: tokens.engineer });
  check('redact.reject-left-config-intact', afterResubmit.status === 200 && afterResubmit.body?.bindings?.[0]?.id === 'gate-probe', { binding: afterResubmit.body?.bindings?.[0]?.id });
  await call(server.base, { method: 'POST', pathname: '/api/protocol/config', token: tokens.engineer, body: { schema: 'digital-twin/field-addresses@1', writeThrough: false, bindings: [] } });
  const cleared = await (await readFile(addressFile, 'utf8').catch(() => '')).length;
  check('redact.test-left-no-address-file-in-project', !(await stat(path.join(root, 'data', 'field-addresses.json')).catch(() => null)), { projectAddressFileExists: false, tempFileBytes: cleared });

  // ── 7) TLS：自签 + 环回，只证明服务端 TLS 生效，不代表现场 TLS 已验证 ────────
  const keyFile = path.join(tmp, 'gate-key.pem');
  const certFile = path.join(tmp, 'gate-cert.pem');
  let openssl = true;
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-days', '1', '-nodes',
      '-keyout', keyFile, '-out', certFile, '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
  } catch (error) {
    openssl = false;
    check('tls.skipped-no-openssl', true, { reason: String(error.message ?? error).slice(0, 160), verified: false });
  }
  if (openssl) {
    tlsServer = start(4180, { extraArgs: ['--tls-cert', certFile, '--tls-key', keyFile] });
    tlsServer.base = 'https://127.0.0.1:4180';
    const agent = new https.Agent({ ca: [await readFile(certFile)], checkServername: false });
    const tlsGet = (options) => new Promise(resolve => {
      const request = https.request({ ...options, agent, rejectUnauthorized: false }, response => {
        let text = '';
        response.on('data', chunk => { text += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, text, setCookie: response.headers['set-cookie'] }));
      });
      request.on('error', error => resolve({ status: 0, text: String(error.message ?? error) }));
      request.end();
    });
    const deadline = Date.now() + 30000;
    let tlsUp = { status: 0 };
    while (Date.now() < deadline) {
      tlsUp = await tlsGet({ host: '127.0.0.1', port: 4180, path: '/api/health', method: 'GET' });
      if (tlsUp.status === 200 || tlsUp.status === 401) break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    const tlsHandshake = await tlsGet({ host: '127.0.0.1', port: 4180, path: '/api/session', method: 'POST', headers: { Authorization: `Bearer ${tokens.operator}` } });
    const secureCookie = String(Array.isArray(tlsHandshake.setCookie) ? tlsHandshake.setCookie[0] : tlsHandshake.setCookie ?? '');
    // 明文打到 https 端口必须失败，否则说明 TLS 只是摆设。
    const plainToTls = await fetch('http://127.0.0.1:4180/api/health').then(res => ({ status: res.status }), () => ({ status: 0 }));
    check('tls.serves-https', tlsUp.status === 401 || tlsUp.status === 200, { status: tlsUp.status });
    check('tls.session-over-https-secure-cookie', tlsHandshake.status === 200 && secureCookie.includes('Secure') && secureCookie.includes('HttpOnly'), { status: tlsHandshake.status, cookie: secureCookie.slice(0, 120) });
    check('tls.http-to-tls-port-rejected', plainToTls.status === 0, plainToTls);
    tlsServer.proc.kill();
    await tlsServer.done;
  }
} finally {
  server?.proc.kill();
  tlsServer?.proc.kill();
  await Promise.all([server?.done, tlsServer?.done].filter(Boolean));
  await rm(tmp, { recursive: true, force: true });
}

const report = {
  schema: 'digital-twin/security-baseline@1',
  generatedAt: new Date().toISOString(),
  ok: failures.length === 0,
  scope: 'offline-loopback',
  verifiedBy: {
    tokens: 'generated in this run, stored as sha256 or env: reference only',
    tls: 'self-signed loopback certificate (openssl) — not a field trust chain',
    plc: 'no field PLC contacted; address table lived in a temp file and was deleted',
  },
  unverified: [
    'Field TLS certificate authority, field network segmentation and field account provisioning are not verified here.',
    'Token revocation is per-process: restarting the server drops sessions (no external IdP in this release).',
  ],
  checks,
  failures,
};
await writeFile(path.join(root, 'evidence', 'security-baseline.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures: failures.map(f => f.name) }, null, 2));
process.exitCode = failures.length ? 1 : 0;
