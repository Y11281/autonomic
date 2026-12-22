// W6b 重启留存门：这一班没处理完的事，不该因为进程重启变成没人管过——也不该被伪造成已经管过。
//
// 门要回答的是四个现场问题：
//   1. 确认能不能跨重启接回来？接回来时署名、时间、备注必须还是原来那个人那一刻写的。
//   2. 条件没回来时会不会凭空挂确认？（告警 id 不在场就不许出现「已确认」的行——伪装成已处理比丢失更坏）
//   3. 认领窗口关了以后再出现的同 id 告警，算旧账还是新事件？（必须是新事件）
//   4. 状态文件坏了/写不进去时，控制面还在不在？（还在，且如实报，不许把「读回失败」说成「从没写过」）
//
// 租约那一半单独有条硬规矩：只认「最后一次心跳还在 TTL 内」的那一条。把过期租约接回来，
// 等于把这条线锁给一个可能已经不存在的浏览器，下一个人只能干看着 claim 被拒。
//
// 用法：node tools/verify-state-persistence.mjs
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const servePath = path.join(root, 'viewer', 'serve.mjs');
const drill = pathToFileURL(path.join(root, 'tools', 'alarm-drill.mjs')).href;
const { createRuntimeState, loadRuntimeState } = await import(pathToFileURL(path.join(root, 'viewer', 'src', 'server', 'runtime-state.ts')).href);
const { createAlarmLedger } = await import(pathToFileURL(path.join(root, 'viewer', 'src', 'sim', 'alarm-ledger.ts')).href);
const SCHEMA = 'digital-twin/runtime-state@1';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-state-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' || detail == null ? detail ?? null : JSON.parse(JSON.stringify(detail)) });
  if (!ok) failures.push({ name, detail });
};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const ALARM_ID = 'world:stepError';

const stateFile = path.join(tmp, 'state', 'runtime.json');
const fieldAddresses = path.join(tmp, 'field-addresses.json');

/**
 * 每一条腿都自带台账/状态/地址表去向：默认路径在工程根，门要是写进去，
 * 下一门起来就会把上一门的租约与确认当成「上一班留下的」接走——那不再是被测行为，是串台。
 * drill=true 时挂上步进异常注入器，用来复现一条 id 固定的真告警。
 */
function start(port, { state = stateFile, window = '15', leaseTtl = '120', drill: withDrill = false, env = {} } = {}) {
  const proc = spawn(process.execPath, [
    ...(withDrill ? ['--import', drill] : []),
    servePath, '--no-auto', '--no-audit', '--port', String(port),
    ...(state === null ? ['--no-state'] : ['--state', state, '--restore-window', String(window)]),
    '--lease-ttl', String(leaseTtl),
  ], {
    cwd: root,
    env: { ...process.env, TWIN_FIELD_ADDRESSES: fieldAddresses, DT_DRILL_STEP_AT: '0', ...env },
  });
  let stderr = '';
  let stdout = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  proc.stdout.on('data', chunk => { stdout += chunk.toString(); });
  return { proc, get stderr() { return stderr; }, get stdout() { return stdout; }, base: `http://127.0.0.1:${port}` };
}

// 世界要加载约半分钟，等待窗口给足；每次探测自带 3 s 超时，免得一个挂住的 fetch 吃光整个窗口。
async function untilUp(base, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return await res.json();
    } catch {
      // 还没起来
    }
    await sleep(300);
  }
  return null;
}

async function call(base, pathname, { method = 'GET', body } = {}) {
  const res = await fetch(base + pathname, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 原样带出 */ }
  return { status: res.status, json, text };
}
const health = async base => (await call(base, '/api/health')).json;
const alarms = async base => (await call(base, '/api/alarms')).json;
const rowOf = (doc, id) => (doc?.alarms ?? []).find(row => row.id === id) ?? null;
/** 落盘排在请求之后且带防抖，所以「此刻还没写」是常态而不是结论：等不到才算失败。 */
async function stateWhen(test, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let doc = null;
  for (;;) {
    try { doc = JSON.parse(await readFile(stateFile, 'utf8')); } catch { doc = null; }
    if (doc && test(doc)) return doc;
    if (Date.now() > deadline) return doc;
    await sleep(150);
  }
}
const readState = async file => JSON.parse(await readFile(file ?? stateFile, 'utf8'));
const litter = async dir => (await readdir(dir)).filter(name => name.endsWith('.tmp'));

let server = null;
try {
  // ══ 模块级：不靠 HTTP 就能证的那几条规矩（先跑，秒级反馈且不占 CPU）════════
  {
    const dir = path.join(tmp, 'module');
    const file = path.join(dir, 'runtime.json');
    let payload = { control: { clientId: '甲', claimedAt: 1, lastSeenAt: 2 }, acks: [{ id: 'a', owner: 'x', at: 1, clock: 0, note: '' }] };
    const store = createRuntimeState(file, { read: () => ({ schema: SCHEMA, savedAt: Date.now(), leaseMs: 120000, ...payload }), debounceMs: 60 });
    check('state.disabled-switch', createRuntimeState(null, { read: () => ({}) }).enabled === false);
    store.schedule();
    await store.flush();
    const first = JSON.parse(await readFile(file, 'utf8'));
    check('state.file-shape', first.schema === SCHEMA && first.control.clientId === '甲' && first.acks.length === 1 && typeof first.savedAt === 'number' && first.leaseMs === 120000,
      { keys: Object.keys(first), acks: first.acks.length });
    check('state.dir-created', (await stat(dir)).isDirectory() && (await litter(dir)).length === 0, await readdir(dir));
    // 内容没变就不该碰盘：savedAt 每次都变，把它当判据等于每 10 秒实写一次。
    await sleep(120);
    store.schedule();
    await store.flush();
    const same = JSON.parse(await readFile(file, 'utf8'));
    check('state.unchanged-payload-not-rewritten', same.savedAt === first.savedAt && store.lastSavedAt === first.savedAt, { first: first.savedAt, same: same.savedAt });
    payload = { control: null, acks: [] };
    await sleep(20);
    store.schedule();
    await store.flush();
    const second = JSON.parse(await readFile(file, 'utf8'));
    check('state.changed-payload-rewritten', second.savedAt > first.savedAt && second.control === null && second.acks.length === 0 && (await litter(dir)).length === 0,
      { savedAt: second.savedAt, control: second.control });
    // 目录被一个普通文件占住：写不进去只许计数，不许把调用方（起服路径与退出路径）炸了。
    const blocker = path.join(tmp, 'blocker');
    await writeFile(blocker, '占位：让它当不成目录');
    const broken = createRuntimeState(path.join(blocker, 'nested', 'runtime.json'), { read: () => ({ schema: SCHEMA, savedAt: 1, leaseMs: 1, control: null, acks: [] }) });
    let threw = null;
    try { broken.schedule(); await broken.flush(); } catch (error) { threw = String(error); }
    check('state.write-failure-soft', !threw && broken.writeErrors >= 1 && broken.enabled === true, { threw, writeErrors: broken.writeErrors });
    // 读侧：没有文件是常态（本机第一次起服），不算错误也不报；读到的是目录才叫「读不到」。
    // （父路径被普通文件占住这种，在 Windows 上 readFile 直接回 ENOENT，与「还没写过」分不开，不拿它当证据。）
    const missing = await loadRuntimeState(path.join(tmp, 'module', 'nothing-here.json'));
    await writeFile(path.join(tmp, 'corrupt.json'), '这不是 JSON');
    const corruptRead = await loadRuntimeState(path.join(tmp, 'corrupt.json'));
    await writeFile(path.join(tmp, 'otherschema.json'), JSON.stringify({ schema: 'digital-twin/runtime-state@9', savedAt: 1 }));
    const otherRead = await loadRuntimeState(path.join(tmp, 'otherschema.json'));
    const unreadable = await loadRuntimeState(dir);
    check('state.read-tolerates-missing-and-bad', missing.doc === null && missing.error === null
      && unreadable.error && /读不到/.test(unreadable.error) && corruptRead.error && /合法 JSON/.test(corruptRead.error)
      && otherRead.doc === null && /schema/.test(otherRead.error), {
      missing: missing.error, unreadable: unreadable.error, unparsable: corruptRead.error, otherVersion: otherRead.error,
    });

    // 告警账本：坏条目单条丢，不整体放弃；首帧前落盘必须把待定的确认一起带走。
    const ledger = createAlarmLedger({ restoreWindowMs: 5000 });
    const accepted = ledger.restoreAcks([
      { id: ALARM_ID, owner: '值班员甲', at: 111, clock: 3.5, note: '夜班已看过' },
      { id: '', owner: '没署名', at: 1 },
      { id: '没有署名', owner: '   ', at: 2 },
      { id: '时间不是数', owner: '乙', at: '不是数' },
      null,
    ]);
    const carried = ledger.openAcks();
    check('state.restore-validates-per-item', accepted === 1 && carried.length === 1 && carried[0].id === ALARM_ID && carried[0].owner === '值班员甲', { accepted, carried });
    const restoredDoc = ledger.sync([{ id: ALARM_ID, severity: 'critical', scope: 'world', device: '', name: '忠实驱动运行时', code: 'RUNTIME_STEP_ERROR', text: '接回来', at: 9 }], 9);
    const restoredRow = rowOf(restoredDoc, ALARM_ID);
    check('state.ack-applied-with-original-signature', restoredRow?.state === 'acked' && restoredRow?.ack?.owner === '值班员甲'
      && restoredRow?.ack?.at === 111 && restoredRow?.ack?.clock === 3.5 && restoredRow?.ack?.restored === true
      && restoredDoc.counts.acked === 1 && restoredDoc.counts.unacked === 0, restoredRow?.ack ?? null);
    check('state.restore-noted-in-ledger-audit', restoredDoc.audit.some(a => a.action === 'ack' && String(a.note).includes('重启前已由 值班员甲')), restoredDoc.audit.slice(0, 3));
    check('state.openacks-after-apply-still-lists-it', ledger.openAcks().length === 1, ledger.openAcks());

    // 条件不在场时不许凭空挂确认（这条是「不伪造」那一半）。
    const ghost = createAlarmLedger({ restoreWindowMs: 5000 });
    ghost.restoreAcks([{ id: 'never:seen', owner: '值班员乙', at: 5, clock: 1, note: '另一班' }]);
    const ghostDoc = ghost.sync([], 1);
    check('state.ghost-ack-not-fabricated', ghostDoc.alarms.length === 0 && ghostDoc.counts.acked === 0
      && ghost.restoreStats.applied === 0 && ghost.restoreStats.dropped === 0 && ghost.restoreStats.stillWaiting === 1, ghost.restoreStats);

    // 窗口关了再出现的同 id 是新事件：拿上一班的确认去顶，等于把一次真告警伪装成已处理。
    const late = createAlarmLedger({ restoreWindowMs: 30 });
    late.restoreAcks([{ id: 'late:clamped', owner: '值班员丙', at: 7, clock: 2, note: '过期不候' }]);
    late.sync([], 2);
    await sleep(90);
    const lateDoc = late.sync([{ id: 'late:clamped', severity: 'warning', scope: 'joint', device: 'd', name: '迟到的限位', code: 'JOINT_CLAMPED', text: '新一次', at: 3 }], 3);
    const lateRow = rowOf(lateDoc, 'late:clamped');
    check('state.window-closed-means-new-event', lateRow?.state === 'active' && !lateRow?.ack
      && late.restoreStats.closed === true && late.restoreStats.dropped === 1 && late.restoreStats.applied === 0, { row: lateRow?.state, stats: late.restoreStats });
  }

  // ══ 第一腿：真告警 + 真确认 + 真租约，落盘 ════════════════════════════════
  server = start(4197, { drill: true });
  const up1 = await untilUp(server.base);
  if (!up1) throw new Error('第一腿的 serve 没起来：' + server.stderr.slice(0, 400) + server.stdout.slice(-400));
  // 开机就会排一次落盘（空状态也要留一份带时间戳的当下），所以这里只断言「没写坏、没读到旧账」。
  check('state.health-block-present', up1.runtimeState?.enabled === true && path.resolve(up1.runtimeState.file) === stateFile
    && up1.runtimeState.acksQueued === 0 && up1.runtimeState.writeErrors === 0 && up1.runtimeState.restoreError === null, up1.runtimeState);
  const step1 = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'step', clientId: 'gate-state' } });
  const alarms1 = await alarms(server.base);
  const row1 = rowOf(alarms1, ALARM_ID);
  check('state.alarm-raised-and-unacked', step1.status === 200 && row1?.state === 'active' && alarms1.counts.unacked >= 1, {
    step: step1.status, code: step1.json?.code, row: row1?.state ?? null, counts: alarms1.counts,
  });
  const ack1 = await call(server.base, '/api/alarms/ack', { method: 'POST', body: { id: ALARM_ID, owner: '值班员甲', note: '夜班已看过' } });
  check('state.ack-accepted', ack1.status === 200 && ack1.json?.ok === true && rowOf(ack1.json?.alarms, ALARM_ID)?.state === 'acked', { status: ack1.status, code: ack1.json?.code });
  // 上面那条 step 命令用具名 clientId 执行时就已经拿了租约，所以这里必须用同一个人 claim：
  // 换个人 claim 会撞 CONTROL_BUSY（那是对的），本门要证的是租约会落盘、会接手。
  const claim1 = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'claim', clientId: 'gate-state' } });
  check('state.lease-claimed', claim1.status === 200 && claim1.json?.control?.clientId === 'gate-state', { status: claim1.status, control: claim1.json?.control ?? null });

  const saved1 = await stateWhen(doc => doc.acks?.some(a => a.id === ALARM_ID) && doc.control?.clientId === 'gate-state');
  check('state.file-carries-ack-and-lease', saved1?.schema === SCHEMA && saved1.acks?.length === 1
    && saved1.acks[0].owner === '值班员甲' && saved1.acks[0].note === '夜班已看过' && saved1.control?.clientId === 'gate-state'
    && Number.isFinite(saved1.control?.lastSeenAt), saved1);
  const h1 = await health(server.base);
  check('state.saved-at-reflected-in-health', h1.runtimeState.lastSavedAt === saved1?.savedAt && h1.runtimeState.writeErrors === 0 && (await litter(path.dirname(stateFile))).length === 0, {
    health: h1.runtimeState.lastSavedAt, file: saved1?.savedAt, litter: await litter(path.dirname(stateFile)),
  });
  // Windows 上 kill 走 TerminateProcess，退出前的 flush 钩子根本轮不到跑（那是给现场 Linux 服务管理器留的）。
  // 所以这里靠防抖落盘证明「确认已经在了」，而不是靠优雅退出。
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第二腿：重启接手（活租约 + 条件回来后的确认）════════════════════════════
  server = start(4198, { drill: true, window: '20' });
  const up2 = await untilUp(server.base);
  if (!up2) throw new Error('第二腿的 serve 没起来：' + server.stderr.slice(0, 400));
  const rs2 = up2.runtimeState;
  check('state.restart-reads-back', rs2.acksQueued === 1 && rs2.leaseRestored === true && rs2.restoreError === null
    && rs2.corruptFile === null && rs2.restoredFrom?.savedAt === saved1?.savedAt && rs2.ackRestoreWindowMs === 20000, rs2);
  // 租约接回来必须真的还在管人：换个人 claim 要撞墙，否则「接手」只是日志好看。
  const busy = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'claim', clientId: 'gate-other' } });
  check('state.restored-lease-still-gates', up2.control?.clientId === 'gate-state' && busy.status === 409 && busy.json?.code === 'CONTROL_BUSY', {
    control: up2.control ?? null, status: busy.status, code: busy.json?.code,
  });
  // 此刻条件还没回来（世界是新建的）：待定的确认只许排队，不许在界面上凭空挂一条「已确认」。
  const before2 = await alarms(server.base);
  const stats2 = (await health(server.base)).runtimeState.restoreStats;
  check('state.no-phantom-row-before-condition', rowOf(before2, ALARM_ID) === null && before2.counts.acked === 0
    && stats2?.applied === 0 && stats2?.stillWaiting === 1, { counts: before2.counts, stats: stats2 });
  // 同一条命令在同一次开机里复现同一条告警 id：窗口内出现 → 上一班的确认接回来，署名/时间/备注一个都不改。
  await call(server.base, '/api/command', { method: 'POST', body: { kind: 'step', clientId: 'gate-state' } });
  const after2 = await alarms(server.base);
  const row2 = rowOf(after2, ALARM_ID);
  check('state.ack-survives-restart', row2?.state === 'acked' && row2?.ack?.owner === '值班员甲' && row2?.ack?.at === saved1?.acks[0]?.at
    && row2?.ack?.clock === saved1?.acks[0]?.clock && row2?.ack?.note === '夜班已看过' && row2?.ack?.restored === true, { row: row2?.ack ?? null, saved: saved1?.acks?.[0] });
  check('state.restored-ack-honest-audit', after2.audit.some(a => a.action === 'ack' && String(a.note).includes('重启前已由 值班员甲'))
    && after2.audit.some(a => a.action === 'raise'), after2.audit.slice(0, 4).map(a => `${a.action}:${String(a.note).slice(0, 40)}`));
  const h2 = await health(server.base);
  check('state.restore-stats-account', h2.runtimeState.restoreStats?.pending === 1 && h2.runtimeState.restoreStats?.applied === 1
    && h2.runtimeState.restoreStats?.dropped === 0 && h2.runtimeState.restoreStats?.stillWaiting === 0, h2.runtimeState.restoreStats);
  const saved2 = await stateWhen(doc => doc.acks?.[0]?.id === ALARM_ID, 4000);
  check('state.restart-keeps-file-consistent', saved2?.control?.clientId === 'gate-state' && saved2?.acks?.length === 1, saved2);
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第三腿：过期租约不接手 + 认领不到的确认如实报丢 ════════════════════════
  const stale = Date.now() - 3600_000;
  await writeFile(stateFile, JSON.stringify({
    schema: SCHEMA,
    savedAt: Date.now() - 3600_000,
    leaseMs: 120000,
    control: { clientId: 'ghost-browser', claimedAt: stale, lastSeenAt: stale },
    acks: [{ id: 'never:seen', owner: '值班员乙', at: stale, clock: 11.5, note: '另一班的事' }],
  }, null, 2));
  server = start(4199, { window: '0', leaseTtl: '60' });
  const up3 = await untilUp(server.base);
  if (!up3) throw new Error('第三腿的 serve 没起来：' + server.stderr.slice(0, 400));
  check('state.expired-lease-not-restored', up3.runtimeState.leaseRestored === false && up3.runtimeState.acksQueued === 1
    && up3.control === null && up3.leaseTtlMs === 60000, { leaseRestored: up3.runtimeState.leaseRestored, control: up3.control });
  const fresh = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'claim', clientId: 'gate-new' } });
  check('state.line-usable-after-expiry', fresh.status === 200 && fresh.json?.control?.clientId === 'gate-new', { status: fresh.status, code: fresh.json?.code });
  const doc3 = await alarms(server.base);
  const stats3 = (await health(server.base)).runtimeState.restoreStats;
  check('state.ghost-ack-dropped-not-fabricated', stats3?.pending === 1 && stats3.applied === 0 && stats3.dropped === 1 && stats3.closed === true
    && doc3.alarms.every(row => row.state !== 'acked'), { stats: stats3, acked: doc3.alarms.filter(row => row.state === 'acked').map(row => row.id) });
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第四腿：状态文件坏了（非 JSON）——照实报、留原件、控制面照常 ═════════════
  const brokenText = '这不是 JSON：上一轮被编辑器截断了\n{"schema"';
  await writeFile(stateFile, brokenText);
  server = start(4200, { window: '10' });
  const up4 = await untilUp(server.base);
  if (!up4) throw new Error('第四腿的 serve 没起来：' + server.stderr.slice(0, 400));
  check('state.corrupt-file-declared-not-denied', up4.runtimeState.restoreError && /合法 JSON/.test(up4.runtimeState.restoreError)
    && up4.runtimeState.acksQueued === 0 && up4.runtimeState.leaseRestored === false && up4.runtimeState.enabled === true, up4.runtimeState);
  check('state.corrupt-original-preserved', up4.runtimeState.corruptFile && (await readFile(up4.runtimeState.corruptFile, 'utf8')) === brokenText, {
    corruptFile: up4.runtimeState.corruptFile,
  });
  const cmd4 = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'pause', clientId: 'gate-recover' } });
  const saved4 = await stateWhen(doc => doc.control?.clientId === 'gate-recover');
  const h4 = await health(server.base);
  check('state.corrupt-file-does-not-block-writes', cmd4.status === 200 && saved4?.schema === SCHEMA
    && saved4.control.clientId === 'gate-recover' && saved4.acks.length === 0 && h4.runtimeState.writeErrors === 0, {
    status: cmd4.status, saved: saved4?.control ?? null, writeErrors: h4.runtimeState.writeErrors,
  });
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第五腿：版本对不上（schema 变了）也不许猜上一条是谁 ════════════════════
  await writeFile(stateFile, JSON.stringify({ schema: 'digital-twin/runtime-state@9', savedAt: Date.now(), leaseMs: 1, control: { clientId: 'x', claimedAt: 1, lastSeenAt: 1 }, acks: [{ id: 'a', owner: 'b', at: 1, clock: 0, note: '' }] }));
  server = start(4201, { window: '10' });
  const up5 = await untilUp(server.base);
  if (!up5) throw new Error('第五腿的 serve 没起来：' + server.stderr.slice(0, 400));
  check('state.other-version-starts-clean', up5.runtimeState.acksQueued === 0 && up5.runtimeState.leaseRestored === false
    && up5.control === null && /schema/.test(String(up5.runtimeState.restoreError)), up5.runtimeState);
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第六腿：--no-state 只关掉留存，别的全照常（开关必须压过环境变量）════════
  const untouched = path.join(tmp, 'should-not-exist.json');
  server = start(4202, { state: null, env: { TWIN_STATE: untouched } });
  const up6 = await untilUp(server.base);
  if (!up6) throw new Error('第六腿的 serve 没起来：' + server.stderr.slice(0, 400));
  const cmd6 = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'claim', clientId: 'gate-nostate' } });
  await sleep(900);
  let untouchedExists = true;
  try { await stat(untouched); } catch { untouchedExists = false; }
  check('state.no-state-disables-only-persistence', up6.runtimeState.enabled === false && up6.runtimeState.file === null
    && up6.runtimeState.acksQueued === 0 && cmd6.status === 200 && cmd6.json?.control?.clientId === 'gate-nostate' && !untouchedExists, {
    block: up6.runtimeState, claim: cmd6.status, untouchedExists,
  });
  check('state.no-state-says-so-in-health', /归零|未启用/.test(server.stdout.split('\n').find(line => line.startsWith('[state]')) ?? ''), server.stdout.split('\n').find(line => line.startsWith('[state]')));
  server.proc.kill();
  server = null;
  await sleep(900);

  // ══ 第七腿：写不进去（父路径是个普通文件）时控制面必须还活着 ════════════════
  const blocker = path.join(tmp, 'blocker2');
  await writeFile(blocker, '占位：让它当不成目录');
  server = start(4203, { state: path.join(blocker, 'nested', 'runtime.json') });
  const up7 = await untilUp(server.base);
  if (!up7) throw new Error('第七腿的 serve 没起来：' + server.stderr.slice(0, 400));
  const cmd7 = await call(server.base, '/api/command', { method: 'POST', body: { kind: 'claim', clientId: 'gate-dead-disk' } });
  let rs7 = up7.runtimeState;
  for (let i = 0; i < 30 && !(rs7.writeErrors >= 1); i++) {
    await sleep(200);
    rs7 = (await health(server.base)).runtimeState;
  }
  check('state.broken-disk-keeps-control-alive', cmd7.status === 200 && cmd7.json?.control?.clientId === 'gate-dead-disk'
    && rs7.writeErrors >= 1 && rs7.enabled === true && rs7.corruptFile === null, { claim: cmd7.status, block: rs7 });
  check('state.broken-disk-reported-on-console', /\[state\].*写入失败/.test(server.stderr), server.stderr.split('\n').filter(l => l.startsWith('[state]')).join(' | '));
  server.proc.kill();
  server = null;
  await sleep(500);
} catch (error) {
  failures.push({ name: 'state.abort', detail: String(error instanceof Error ? error.stack : error) });
} finally {
  if (server) { server.proc.kill(); await sleep(400); }
}

const report = {
  schema: 'digital-twin/state-persistence-acceptance@1',
  at: new Date().toISOString(),
  ok: failures.length === 0,
  scope: 'offline-loopback',
  note: '环回下的进程重启留存验证：真起停 serve 七轮，确认/租约/坏文件/坏盘各一条腿。Windows 的 kill 走 TerminateProcess，退出前的 flush 钩子不在覆盖范围内（那条路径服务现场 Linux 服务管理器）；本门证的是防抖落盘已在重启前把确认与租约写进盘。真实现场账号体系、共享盘与网络文件系统的 rename 语义、双实例并发写同一份状态不在本门覆盖范围内。',
  stateFile,
  legs: [4197, 4198, 4199, 4200, 4201, 4202, 4203],
  checks,
  failures,
};
await writeFile(path.join(root, 'evidence', 'state-persistence-acceptance.json'), JSON.stringify(report, null, 2));
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.ok ? '' : ' ' + JSON.stringify(c.detail)}`);
console.log(`STATE_PERSISTENCE ${report.ok ? 'OK' : 'FAIL'} ${checks.filter(c => c.ok).length}/${checks.length}`);
await rm(tmp, { recursive: true, force: true });
process.exitCode = failures.length ? 1 : 0;
