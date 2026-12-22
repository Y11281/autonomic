// W6b 操作审计账本门：这本账的价值全在「事后没人能悄悄改过」，所以每一条都要拿真请求证。
//
// 门要回答的是四个现场问题：
//   1. 被拒的动作用不用留痕？（401 无会话、403 角色不足、403 跨站、404 探路——都要在账上）
//   2. 批量下发能不能靠打包降级？（kinds 必须逐条落账，整批被拒也能看出是谁试了 engineer 级命令）
//   3. 账本会不会自己变成泄漏面？（令牌、协议端点口令一个字节都不许落盘）
//   4. 只追加是不是真的？（重启后续写、旧字节逐字节不变、轮动只新建不覆写、裁过账要自己承认）
//
// 界面读账那一半在 tools/verify-audit-ui.mjs；这一门只管接口与磁盘。
// 用法：node tools/verify-audit-journal.mjs
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const servePath = path.join(root, 'viewer', 'serve.mjs');
const { createAuditJournal } = await import(pathToFileURL(path.join(root, 'viewer', 'src', 'server', 'audit-journal.ts')).href);

const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-audit-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' || detail == null ? detail ?? null : JSON.parse(JSON.stringify(detail)) });
  if (!ok) failures.push({ name, detail });
};
const sha256hex = text => createHash('sha256').update(text).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// 令牌现场生成、跑完即弃：门本身不许在工程里留下一把能用的凭据。
const tokens = {
  viewer: 'gate-audit-viewer-' + randomBytes(8).toString('hex'),
  operator: 'gate-audit-operator-' + randomBytes(8).toString('hex'),
  engineer: 'gate-audit-engineer-' + randomBytes(8).toString('hex'),
};
const authFile = path.join(tmp, 'auth.json');
await writeFile(authFile, JSON.stringify({
  tokens: [
    { label: '值守甲', role: 'viewer', tokenSha256: sha256hex(tokens.viewer) },
    { label: '值班员乙', role: 'operator', tokenSha256: sha256hex(tokens.operator) },
    { label: '工程师丙', role: 'engineer', tokenSha256: sha256hex(tokens.engineer) },
  ],
  sessionTtlSec: 300,
  allowOrigins: [],
}, null, 2));

const ledgerFile = path.join(tmp, 'ledger', 'operations.jsonl');
const fieldAddresses = path.join(tmp, 'field-addresses.json');

function start(port, { audit = ledgerFile, noAudit = false } = {}) {
  const proc = spawn(process.execPath, [
    servePath, '--no-auto', '--port', String(port), '--auth', authFile,
    // --no-state：本门只证台账；重启留存由 verify-state-persistence.mjs 单独证，
    // 让上一腿的租约接进下一腿只会把「谁持有控制权」的断言变成猜历史。
    '--no-state',
    ...(noAudit ? ['--no-audit'] : ['--audit', audit]),
  ], { cwd: root, env: { ...process.env, TWIN_FIELD_ADDRESSES: fieldAddresses } });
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
    await sleep(250);
  }
  return false;
}

async function call(base, pathname, { method = 'GET', cookie, body, headers = {} } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应原样带出 */ }
  return { status: res.status, json, text };
}

/** 握手拿 Cookie：账上「谁登录的」只能由真握手产生，伪造不了。 */
async function login(base, token) {
  const res = await fetch(base + '/api/session', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  const raw = (res.headers.getSetCookie?.() ?? [])[0] ?? res.headers.get('set-cookie') ?? '';
  return { ok: res.ok, status: res.status, cookie: (raw.split(';')[0] ?? '').trim() };
}

/** 读账走 /api/audit（operator 级）：这条链路本身就是被审的对象，不开旁路读文件做断言。 */
async function ledgerViaApi(base, cookie, limit = 400) {
  const res = await call(base, `/api/audit?limit=${limit}`, { cookie });
  const book = res.json ?? {};
  return { status: res.status, ...book, entries: Array.isArray(book.entries) ? book.entries : [] };
}
const where = (entries, predicate) => entries.filter(predicate);
const readRaw = async () => {
  try { return await readFile(ledgerFile, 'utf8'); } catch { return ''; }
};
/**
 * 直接读盘断言前先等这一条落盘：记账排在回包之后（不能让磁盘慢过一次控制面响应），
 * 所以「文件里此刻还没有」是常态而不是结论。等不到才算失败。
 */
async function rawLedgerWhen(test, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  let text = await readRaw();
  while (!test(text) && Date.now() < deadline) {
    await sleep(120);
    text = await readRaw();
  }
  return text;
}

let server = null;
try {
  // ── 第一段：上锁 + 记账 ────────────────────────────────────────────────────
  server = start(4193);
  if (!await untilUp(server.base)) throw new Error('serve 没起来：' + server.stderr.slice(0, 400));

  const denied = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'pause' } });
  const bookAttempt = await call(server.base, '/api/audit');
  const op = await login(server.base, tokens.operator);
  const vi = await login(server.base, tokens.viewer);
  // 只读刷新先跑几条带会话的 200：这一步证明的是「界面每帧都读的东西不会把台账淹掉」。
  for (let i = 0; i < 4; i++) await call(server.base, '/api/frame', { cookie: op.cookie });
  await call(server.base, '/api/health', { cookie: op.cookie });
  let book = await ledgerViaApi(server.base, op.cookie);

  check('audit.denial-401-ledgered', denied.status === 401 && where(book.entries, e => e.status === 401 && e.path === '/api/command').length === 1, {
    status: denied.status, seen: where(book.entries, e => e.status === 401).map(e => e.path),
  });
  // 台账对没登录的人也是一张人因地图：读它本身要 operator，而这一次尝试同样进了账。
  check('audit.ledger-read-gated-and-tried', bookAttempt.status === 401 && where(book.entries, e => e.path === '/api/audit' && e.status === 401).length === 1, {
    status: bookAttempt.status, code: bookAttempt.json?.code,
  });
  check('audit.read-success-not-ledgered', where(book.entries, e => (e.method === 'GET' || e.method === 'HEAD') && e.status < 400).length === 0,
    where(book.entries, e => e.status < 400).map(e => `${e.method} ${e.path}`));
  check('audit.login-ledgered', where(book.entries, e => e.path === '/api/session' && e.method === 'POST').filter(e => e.ok).length === 2
    && book.entries.some(e => e.actor?.role === 'operator' && e.actor?.label === '值班员乙' && String(e.summary).includes('登录成功')),
  where(book.entries, e => e.path === '/api/session').map(e => ({ m: e.method, ok: e.ok, role: e.actor?.role, summary: e.summary })));
  // 令牌只在那一跳出现。这一条放到最后判：三把令牌都用过、口令也提交过以后，
  // 「文件里没有」才是一句说过整个现场的话，而不是工程师还没登录的错觉。
  await rawLedgerWhen(t => t.includes('登录成功'));

  const viewerCommand = await call(server.base, '/api/command', { method: 'POST', cookie: vi.cookie, body: { kind: 'pause' } });
  const viewerBatch = await call(server.base, '/api/batch', { method: 'POST', cookie: vi.cookie, body: { commands: [{ kind: 'resume' }, { kind: 'takeover' }] } });
  book = await ledgerViaApi(server.base, op.cookie);
  const roleDenials = where(book.entries, e => e.code === 'ROLE_DENIED');
  check('audit.role-denial-ledgered', viewerCommand.status === 403 && viewerBatch.status === 403
    && roleDenials.some(e => e.actor?.role === 'viewer' && String(e.summary).includes('operator')),
  roleDenials.map(e => ({ path: e.path, role: e.actor?.role, summary: e.summary })));
  // 打包降级要藏不住：整批被拒时 kinds 得把每一条都列出来，包括那条真正越级的 takeover。
  const batchDenial = roleDenials.find(e => e.path === '/api/batch');
  check('audit.batch-kinds-visible', Array.isArray(batchDenial?.kinds) && batchDenial.kinds.includes('resume') && batchDenial.kinds.includes('takeover'), batchDenial?.kinds ?? null);

  const okCommand = await call(server.base, '/api/command', { method: 'POST', cookie: op.cookie, body: { kind: 'pause', clientId: 'gate-audit', requestId: 'gate-run-1' } });
  check('audit.command-success-ledgered', okCommand.status === 200, { status: okCommand.status });

  // 中文署名要按 UTF-8 落盘：这一条走真 JSON 请求体，不是控制台回显。
  const ack = await call(server.base, '/api/alarms/ack', { method: 'POST', cookie: op.cookie, body: { id: 'gate-alarm', owner: '值班员甲' } });
  check('audit.ack-denial-ledgered', ack.status === 400 && ack.json?.code === 'ALARM_NOT_FOUND', { status: ack.status, code: ack.json?.code });

  // 地址表里那句 user:pass 最容易跟着摘要一起进账：改表要 engineer，operator 先被挡；
  // 换成 engineer 提交后，口令只许留在配置文件里，不许进人人都能翻的值班台账。
  const secret = 'Sup3rSecret-' + randomBytes(4).toString('hex');
  const payload = {
    schema: 'digital-twin/field-addresses@1',
    writeThrough: false,
    bindings: [{ id: 'gate-bind', tag: 'Shift', protocol: 'opcua', endpoint: `opc.tcp://gate:${secret}@127.0.0.1:4840`, address: 'ns=2;s=Shift', dataType: 'bool', direction: 'read' }],
  };
  const asOp = await call(server.base, '/api/protocol/config', { method: 'POST', cookie: op.cookie, body: payload });
  const en = await login(server.base, tokens.engineer);
  const asEn = await call(server.base, '/api/protocol/config', { method: 'POST', cookie: en.cookie, body: payload });
  const rawAfterProto = await rawLedgerWhen(t => t.includes('保存协议绑定'));
  book = await ledgerViaApi(server.base, op.cookie);
  check('audit.protocol-secret-not-ledgered', asOp.status === 403 && asEn.status === 200
    && rawAfterProto.includes('保存协议绑定') && !rawAfterProto.includes(secret), {
    op: asOp.status, en: asEn.status, hasEntry: rawAfterProto.includes('保存协议绑定'), leaked: rawAfterProto.includes(secret),
  });

  const crossSite = await call(server.base, '/api/command', { method: 'POST', cookie: op.cookie, body: { kind: 'pause' }, headers: { 'Sec-Fetch-Site': 'cross-site', Origin: 'http://elsewhere.invalid' } });
  const unknownGet = await call(server.base, '/api/nope', { cookie: op.cookie });
  const unknownPost = await call(server.base, '/api/nope', { method: 'POST', cookie: op.cookie, body: {} });
  const gatedRead = await call(server.base, '/api/audit', { cookie: vi.cookie });
  const signout = await call(server.base, '/api/session', { method: 'DELETE', cookie: vi.cookie });
  book = await ledgerViaApi(server.base, op.cookie);
  check('audit.cross-site-denial-ledgered', crossSite.status === 403 && where(book.entries, e => e.code === 'ORIGIN_DENIED').length >= 1, { status: crossSite.status });
  // 有人拿探路请求撞不存在的接口，恰恰是最该留痕的一类（扫描器与误配置都长这样）。
  check('audit.probe-404-ledgered', unknownGet.status === 404
    && where(book.entries, e => e.path === '/api/nope' && e.status === 404 && e.code === 'NOT_FOUND').length === 1, { status: unknownGet.status, code: unknownGet.json?.code });
  // 认不出的写路径按 engineer 处理（fail-closed）：新接口的门不能默认开着，宁可拒错一个也不能放过一个。
  check('audit.unknown-write-fails-closed', unknownPost.status === 403
    && book.entries.some(e => e.path === '/api/nope' && e.status === 403 && e.code === 'ROLE_DENIED'), { status: unknownPost.status, code: unknownPost.json?.code });
  check('audit.ledger-read-role-denial', gatedRead.status === 403 && book.entries.some(e => e.path === '/api/audit' && e.code === 'ROLE_DENIED'), { status: gatedRead.status });
  check('audit.signout-ledgered', signout.status === 200 && book.entries.some(e => e.path === '/api/session' && e.method === 'DELETE' && String(e.summary).includes('收工')),
    where(book.entries, e => e.method === 'DELETE').map(e => e.summary));

  // 只追加的直接证据：盘上每行时间戳不减、每行都解析得动，且条数与接口读到的一致（没有中途改写）。
  const lines = (await readRaw()).split('\n').filter(Boolean);
  const parsed = lines.map(line => JSON.parse(line));
  check('journal.append-order', parsed.every((entry, i) => i === 0 || entry.at >= parsed[i - 1].at)
    && parsed.every(e => e.at && e.method && e.path && e.actor && typeof e.ok === 'boolean'), { first: parsed[0]?.at, last: parsed[parsed.length - 1]?.at, lines: parsed.length });
  check('journal.tail-newest-first', book.entries.length === parsed.length && book.entries[0].at >= book.entries[book.entries.length - 1].at, {
    api: book.entries.length, onDisk: parsed.length,
  });
  check('journal.summary-carries-actor-and-request', parsed.some(e => e.requestId === 'gate-run-1' && e.ok && e.code === 'OK' && e.kinds?.includes('pause'))
    && parsed.some(e => String(e.summary).includes('值班员甲')) && parsed.some(e => e.summary && String(e.summary).length > 0), {
    requestIds: parsed.filter(e => e.requestId).map(e => e.requestId),
  });

  // ── 第二段：重启后续写同一本账，旧字节一个都不许动 ──────────────────────────
  const before = await readFile(ledgerFile);
  const beforeLines = before.toString('utf8').split('\n').filter(Boolean).length;
  server.proc.kill();
  await sleep(900);
  server = start(4193);
  if (!await untilUp(server.base)) throw new Error('重启后的 serve 没起来：' + server.stderr.slice(0, 400));
  const op2 = await login(server.base, tokens.operator);
  await call(server.base, '/api/command', { method: 'POST', cookie: op2.cookie, body: { kind: 'resume', clientId: 'gate-audit', requestId: 'gate-run-2' } });
  // 记账钩子挂在 res 'finish' 上：客户端收到 200 与队列里排上这条追加之间还有一次事件循环的间隔，
  // 所以先有界等这条 mark 出现在盘上（等不到就是真·没入账，该红），再比接口条数与行数。
  // 接口这边 journal.tail() 会 await 追加队列，它回的条数就是「盘上真有」的条数。
  const deadline = Date.now() + 3000;
  let waited = await readFile(ledgerFile);
  while (!waited.toString('utf8').includes('gate-run-2') && Date.now() < deadline) {
    await sleep(100);
    waited = await readFile(ledgerFile);
  }
  book = await ledgerViaApi(server.base, op2.cookie);
  const after = await readFile(ledgerFile);
  const afterLines = after.toString('utf8').split('\n').filter(Boolean);
  const prefixKept = after.subarray(0, before.length).equals(before);
  check('journal.cross-restart-append', prefixKept && afterLines.length > beforeLines
    && afterLines.some(l => l.includes('gate-run-1')) && afterLines.some(l => l.includes('gate-run-2')), {
    beforeLines, afterLines: afterLines.length, prefixKept, waitedMs: Math.max(0, 3000 - (deadline - Date.now())),
  });
  check('journal.restarted-ledger-complete', book.writeErrors === 0 && book.count === afterLines.length && book.file === path.resolve(ledgerFile)
    && book.pruneFile === path.join(path.dirname(path.resolve(ledgerFile)), 'operations.pruned.jsonl'), {
    count: book.count, onDisk: afterLines.length, file: book.file, pruneFile: book.pruneFile, writeErrors: book.writeErrors,
  });

  // 到这一步三把令牌都真用过、端点口令也提交过：账本与侧账里既不许有明文，也不许有令牌的哈希。
  // 台账是给人翻的，值班墙旁边路过一个人，不该等于拿到一套可用凭据。
  const wholeBook = (await readRaw()) + (await readFile(path.join(path.dirname(ledgerFile), 'operations.pruned.jsonl'), 'utf8').catch(() => ''));
  const secrets = [tokens.viewer, tokens.operator, tokens.engineer, sha256hex(tokens.viewer), sha256hex(tokens.operator), sha256hex(tokens.engineer), secret];
  check('audit.no-credential-bytes-on-disk', secrets.every(s => !wholeBook.includes(s)), {
    bytes: wholeBook.length, leaked: secrets.filter(s => wholeBook.includes(s)).length,
  });

  // ── 第三段：--no-audit 只该关掉留痕，不该动控制面 ───────────────────────────
  const plain = start(4194, { noAudit: true });
  if (!await untilUp(plain.base)) throw new Error('未记账的 serve 没起来：' + plain.stderr.slice(0, 400));
  const plainOp = await login(plain.base, tokens.operator);
  const plainBook = await ledgerViaApi(plain.base, plainOp.cookie);
  const plainCmd = await call(plain.base, '/api/command', { method: 'POST', cookie: plainOp.cookie, body: { kind: 'pause', clientId: 'gate-plain' } });
  // 「这轮没记账」这句话本身也要可信：enabled=false 且 file=null，而不是悄悄写到别处去了。
  check('audit.no-audit-disables-only-the-ledger', plainBook.enabled === false && plainBook.file === null
    && plainBook.entries.length === 0 && String(plainBook.message).length > 0 && plainCmd.status === 200, {
    enabled: plainBook.enabled, file: plainBook.file, message: plainBook.message, cmd: plainCmd.status,
  });
  plain.proc.kill();
  await sleep(500);
  server.proc.kill();
  server = null;
} catch (error) {
  failures.push({ name: 'audit.abort', detail: String(error instanceof Error ? error.stack : error) });
} finally {
  if (server) { server.proc.kill(); await sleep(400); }
}

// ── 模块级：轮动、保留份数、坏行、写不进去时的控制面 ─────────────────────────
// 这几件事用真 HTTP 证明要写满 8 MB，纯浪费电；直接对模块下小上限，断言的是同一条规矩。
{
  const dir = path.join(tmp, 'rotate');
  const file = path.join(dir, 'rot.jsonl');
  const journal = createAuditJournal(file, { maxBytes: 2048, keep: 2 });
  const entry = i => ({ at: 1700000000000 + i, clock: i, method: 'POST', path: '/api/command', actor: { label: '值班员乙', role: 'operator', ip: '127.0.0.1' }, status: 200, ok: true, code: 'OK', summary: `seq-${i}` });
  for (let i = 0; i < 240; i++) journal.record(entry(i));
  await journal.flush();
  // 独立解析一遍代次名（不复用模块里的排序键）：门要能发现「按名字排」这类错，跟着一起排就永远发现不了。
  const ageKey = name => {
    const body = name.slice('rot-'.length, name.length - '.jsonl'.length);
    const cut = body.lastIndexOf('-');
    return [body.slice(0, cut), Number(body.slice(cut + 1))];
  };
  const older = (a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] < b[0] ? -1 : 1);
  const generations = (await readdir(dir)).filter(n => n.startsWith('rot-') && n.endsWith('.jsonl')).sort((a, b) => older(ageKey(a), ageKey(b)));
  const liveLines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
  const parsedAll = [];
  let parseOk = true;
  for (const name of [...generations.map(n => path.join(dir, n)), file]) {
    try {
      for (const line of (await readFile(name, 'utf8')).split('\n').filter(Boolean)) parsedAll.push(JSON.parse(line));
    } catch { parseOk = false; }
  }
  const seqs = parsedAll.map(e => e.summary).filter(s => String(s).startsWith('seq-')).map(s => Number(String(s).slice(4)));
  // 满上限就滚动到新的同级文件、绝不覆写旧账；裁过要在账上承认。
  check('journal.rotation-prune-self-declared', generations.length > 0 && generations.length <= 2
    && liveLines.some(l => l.includes('JOURNAL_PRUNED')) && parseOk, {
    generations: generations.length, liveLines: liveLines.length, parseOk,
  });
  check('journal.rotation-order-preserved', seqs.length > 0 && seqs.every((s, i) => i === 0 || s >= seqs[i - 1]) && seqs[seqs.length - 1] === 239, {
    kept: seqs.length, first: seqs[0], last: seqs[seqs.length - 1],
  });
  // 裁掉的必须严格是最旧的那些：序号一过两位数，按文件名字典序排就会把 -2 当成比 -20 更旧，
  // 于是删掉较新的一代、留下更旧的——这条断言专门盯这个。裁痕读侧账：活账里那几条会跟着滚动一起被裁掉。
  const pruneLines = (await readFile(path.join(dir, 'rot.pruned.jsonl'), 'utf8')).split('\n').filter(Boolean);
  const pruned = pruneLines.map(line => ageKey(String(JSON.parse(line).summary).split('已删除旧账本 ')[1] ?? ''));
  check('journal.pruned-are-the-oldest', pruned.length > 10 && generations.length > 0
    && pruned.every(p => generations.every(g => older(p, ageKey(g)) < 0)), {
    prunedCount: pruned.length, surviving: generations.map(g => ageKey(g)[1]),
  });
  // 侧账只新建不覆写：账本要能自证被裁过，这句不能只写在注释里。
  check('journal.pruned-side-ledger-durable', journal.pruneFile === path.join(dir, 'rot.pruned.jsonl')
    && pruned.length > generations.length && liveLines.some(l => l.includes('JOURNAL_PRUNED')), {
    pruneFile: journal.pruneFile, declared: pruned.length, surviving: generations.length,
  });

  await appendFile(file, '这不是 JSON，该被数进 unreadable 而不是让整本账读不出来\n');
  const tailed = await journal.tail(5000);
  check('journal.tail-counts-unreadable', tailed.unreadable >= 1 && tailed.records.length > 0, { unreadable: tailed.unreadable, records: tailed.records.length });

  // 磁盘满/权限不对时，记账失败不能变成「按停止键没反应」：这里把账本指到一个普通文件底下。
  const blocker = path.join(tmp, 'blocker');
  await writeFile(blocker, '占位：让它当不成目录');
  const broken = createAuditJournal(path.join(blocker, 'nested', 'dead.jsonl'), { maxBytes: 1024, keep: 1 });
  let threw = null;
  try { broken.record(entry(1)); broken.record(entry(2)); } catch (error) { threw = String(error); }
  let flushThrew = null;
  try { await broken.flush(); } catch (error) { flushThrew = String(error); }
  const tailOfBroken = await broken.tail(10);
  check('journal.write-failure-keeps-control-alive', !threw && !flushThrew && broken.writeErrors >= 1 && tailOfBroken.records.length === 0, {
    recordThrew: threw, flushThrew, writeErrors: broken.writeErrors,
  });
}

const report = {
  schema: 'digital-twin/audit-journal-acceptance@1',
  at: new Date().toISOString(),
  ok: failures.length === 0,
  scope: 'offline-loopback',
  note: '环回 + 临时令牌表下的功能验证。现场账号体系、现场网络分段、账本集中转发（syslog/SIEM）与长期留存策略不在本门覆盖范围内。',
  ledgerFile,
  checks,
  failures,
};
await writeFile(path.join(root, 'evidence', 'audit-journal-acceptance.json'), JSON.stringify(report, null, 2));
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.ok ? '' : ' ' + JSON.stringify(c.detail)}`);
console.log(`AUDIT_JOURNAL ${report.ok ? 'OK' : 'FAIL'} ${checks.filter(c => c.ok).length}/${checks.length}`);
await rm(tmp, { recursive: true, force: true });
process.exitCode = failures.length ? 1 : 0;
