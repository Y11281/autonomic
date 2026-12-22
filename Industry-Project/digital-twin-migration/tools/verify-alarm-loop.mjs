// 告警闭环门（W3）—— 三段，全部针对真实代码路径，不用假数据糊弄判定：
//   A 状态机：派生条件 → 新增/确认/消失/重武装/审计，纯逻辑，时钟由测试注入（可复现）。
//   B 步进异常捕获：加载忠实运行时，把 rt.step 换成抛异常（测的是我们这层的边界，
//     不是宣称某个 behavior 真的崩了），断言结构化落账、丢帧、设备归因、保护性暂停。
//   C HTTP 面：起一台 --no-auto 的服务，验证 /api/alarms 账本形状、确认端点的结构化错误、/api/health 计数暴露。
// 用法：node tools/verify-alarm-loop.mjs（自带子进程，不需要先起服务）。
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const checks = [];
const failures = [];
const notes = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) failures.push({ name, detail });
};

const { createAlarmLedger } = await import(pathToFileURL(path.resolve('viewer/src/sim/alarm-ledger.ts')).href);

// ── A 状态机 ────────────────────────────────────────────────────────────────
{
  const rec = (id, severity, text, code = 'DEVICE_HOLD') => ({ id, severity, scope: 'device', device: 'rig-a', name: '状态机样例行', code, text, at: 0 });
  const ledger = createAlarmLedger({ history: 3, audit: 20 });

  let doc = ledger.sync([rec('x:hold', 'warning', '保持中')], 1);
  check('A1 新条件进未确认', doc.counts.warning === 1 && doc.counts.unacked === 1 && doc.counts.acked === 0, JSON.stringify(doc.counts));
  check('A2 审计记新增', doc.audit.some(a => a.action === 'raise' && a.id === 'x:hold'), JSON.stringify(doc.audit.map(a => a.action)));

  doc = ledger.sync([rec('x:hold', 'warning', '保持中')], 2);
  check('A3 同条件重复同步不刷历史', doc.counts.warning === 1 && doc.alarms[0].occurrences === 1 && doc.audit.filter(a => a.action === 'raise').length === 1, JSON.stringify(doc.audit.map(a => a.action)));

  const noOwner = ledger.ack('x:hold', { owner: '   ' }, 3);
  check('A4 匿名确认被拒', noOwner.ok === false && noOwner.code === 'OWNER_REQUIRED' && ledger.get('x:hold').state === 'active', noOwner.code);
  const acked = ledger.ack('x:hold', { owner: '值班甲' }, 4);
  doc = ledger.snapshot(4);
  check('A5 署名确认转已确认', acked.ok === true && doc.counts.acked === 1 && doc.counts.unacked === 0, JSON.stringify(doc.counts));
  check('A6 确认人写进记录', doc.alarms[0].ack?.owner === '值班甲' && doc.alarms[0].ack?.clock === 4, JSON.stringify(doc.alarms[0].ack));
  const twice = ledger.ack('x:hold', { owner: '值班乙' }, 5);
  check('A7 重复确认被拒且不覆盖署名', twice.ok === false && twice.code === 'ALARM_ALREADY_ACKED' && ledger.get('x:hold').ack.owner === '值班甲', twice.code + ' / ' + ledger.get('x:hold').ack?.owner);

  // 条件文本每帧都在变（限位值），确认状态不能被文本刷新抹掉。
  doc = ledger.sync([rec('x:hold', 'warning', '保持中 · 第 7 次采样')], 6);
  check('A8 文本刷新保留确认与首次时间', doc.alarms[0].state === 'acked' && doc.alarms[0].firstSeen.clock === 1 && doc.alarms[0].text.includes('第 7 次'), JSON.stringify({ s: doc.alarms[0].state, f: doc.alarms[0].firstSeen }));

  doc = ledger.sync([], 7);
  check('A9 条件消失进历史', doc.counts.warning === 0 && doc.counts.cleared === 1 && doc.alarms.length === 0 && doc.history[0].cleared?.clock === 7, JSON.stringify(doc.counts));
  const ackCleared = ledger.ack('x:hold', { owner: '值班甲' }, 8);
  check('A10 已消失条件拒绝确认并指向历史', ackCleared.ok === false && ackCleared.code === 'ALARM_CLEARED', ackCleared.code);

  doc = ledger.sync([rec('x:hold', 'warning', '保持中（再次）')], 9);
  check('A11 再现重新武装且累加次数', doc.alarms[0].state === 'active' && doc.alarms[0].occurrences === 2 && doc.alarms[0].ack === null && doc.audit.some(a => a.action === 'rearm'), JSON.stringify({ s: doc.alarms[0].state, n: doc.alarms[0].occurrences }));

  const notAcked = ledger.unack('x:hold', { owner: '值班丙' }, 10);
  check('A12 未确认项不能撤销', notAcked.ok === false && notAcked.code === 'ALARM_NOT_ACKED', notAcked.code);
  ledger.ack('x:hold', { owner: '值班丙' }, 11);
  const unacked = ledger.unack('x:hold', { owner: '值班丁' }, 12);
  doc = ledger.snapshot(12);
  check('A13 交接班撤销确认', unacked.ok === true && doc.counts.unacked === 1 && doc.counts.acked === 0 && doc.audit[0].action === 'unack' && doc.audit[0].owner === '值班丁', JSON.stringify(doc.audit[0]));
  check('A14 未知 id 结构化拒绝', ledger.ack('nope', { owner: '值班甲' }, 13).code === 'ALARM_NOT_FOUND', 'ALARM_NOT_FOUND');

  // 历史淘汰只动已清除项：在场告警不能因为容量被挤掉。
  const tight = createAlarmLedger({ present: 120, history: 2, audit: 40 });
  for (let i = 0; i < 6; i++) {
    tight.sync([rec('live:hold', 'warning', '一直在'), rec(`gone:${i}`, 'info', '瞬时')], i + 1);
    tight.sync([rec('live:hold', 'warning', '一直在')], i + 1.5);
  }
  const tightDoc = tight.snapshot(20);
  check('A15 历史 FIFO 淘汰不吞在场告警', tightDoc.alarms.length === 1 && tightDoc.alarms[0].id === 'live:hold' && tightDoc.history.length === 2, JSON.stringify({ present: tightDoc.alarms.map(a => a.id), history: tightDoc.history.length }));
  notes.push('A 段用注入时钟与合成条件行验证状态机本身；B/C 段才接触真实运行时。');
}

// ── B 忠实运行时的步进异常捕获 ──────────────────────────────────────────────
let adapterWorld = null;
{
  const contract = JSON.parse(await readFile(path.join('contracts', 'device-drive-contract.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join('data', 'manifest.json'), 'utf8'));
  const { createDtWorld } = await import(pathToFileURL(path.resolve('viewer/src/sim/scene-world.ts')).href);
  const { buildAlarms } = await import(pathToFileURL(path.resolve('viewer/src/sim/analytics.ts')).href);
  adapterWorld = await createDtWorld({ contract, manifest, auto: false });
  adapterWorld.running = true;
  const target = adapterWorld.devices.find(d => d.joints.length > 0) ?? adapterWorld.devices[0];
  const boom = new Error('harness: 步进边界注入异常 @ ' + target.instanceId);
  boom.name = 'HarnessStepError';
  const realStep = adapterWorld.rt.step.bind(adapterWorld.rt);
  adapterWorld.rt.step = () => { throw boom; };
  let threw = null;
  const tickBefore = adapterWorld.tick;
  try {
    adapterWorld.stepOnce();
  } catch (error) {
    threw = error;
  }
  check('B1 异常不再冲出 stepOnce', threw === null, threw ? String(threw) : '未抛出');
  check('B2 坏帧被丢弃（tick 与 clock 未前进）', adapterWorld.tick === tickBefore && adapterWorld.clock === 0, `tick=${adapterWorld.tick} clock=${adapterWorld.clock}`);
  const err = adapterWorld.lastError;
  check('B3 结构化落账', err && err.name === 'HarnessStepError' && err.message.includes('harness') && err.streak === 1 && err.tick === tickBefore && typeof err.cycleId === 'number', JSON.stringify(err));
  check('B4 调用栈留痕', Array.isArray(err?.stack) && err.stack.length > 0, JSON.stringify(err?.stack?.slice(0, 1)));
  check('B5 按实例号归因', err?.instanceId === target.instanceId && adapterWorld.device(target.instanceId)?.phase === 'fault', `${err?.instanceId} / ${adapterWorld.device(target.instanceId)?.phase}`);
  const alarms = buildAlarms(adapterWorld);
  const stepAlarm = alarms.alarms.find(a => a.code === 'RUNTIME_STEP_ERROR');
  check('B6 派生出运行时步进异常告警', alarms.counts.critical >= 1 && stepAlarm && stepAlarm.device === target.instanceId, JSON.stringify(stepAlarm));
  const faultAlarm = alarms.alarms.find(a => a.code === 'DEVICE_FAULT');
  check('B7 归因设备同时进故障告警', Boolean(faultAlarm) && faultAlarm.device === target.instanceId, JSON.stringify(faultAlarm?.text));

  for (let i = 0; i < 29; i++) adapterWorld.stepOnce();
  check('B8 连续异常累计计数', adapterWorld.stepErrors === 30 && adapterWorld.errorStreak === 30, `total=${adapterWorld.stepErrors} streak=${adapterWorld.errorStreak}`);
  check('B9 到阈值保护性暂停', adapterWorld.running === false, 'running=' + adapterWorld.running);
  adapterWorld.stepOnce();
  check('B9b 暂停后不再刷计数', adapterWorld.stepErrors === 30 && adapterWorld.errorStreak === 30, `total=${adapterWorld.stepErrors} streak=${adapterWorld.errorStreak}`);
  const snap = adapterWorld.snapshot();
  check('B10 快照暴露异常概览', snap.errors?.total === adapterWorld.stepErrors && snap.errors?.streak === adapterWorld.errorStreak && snap.errors?.last?.name === 'HarnessStepError', JSON.stringify(snap.errors?.total) + '/' + JSON.stringify(snap.errors?.streak));
  check('B11 事件流带 error 级', adapterWorld.events.some(e => e.level === 'error'), JSON.stringify(adapterWorld.events.slice(0, 2).map(e => e.level)));

  // 恢复：接回真 step，走公开复位路径应清掉 lastError/streak 但保留累计数（累计数是历史）。
  adapterWorld.rt.step = realStep;
  adapterWorld.resetAll();
  for (let i = 0; i < 120 && adapterWorld.isResetting; i++) await new Promise(resolve => setTimeout(resolve, 250));
  check('B12 复位后错误指针清零、历史总数保留', adapterWorld.lastError === null && adapterWorld.errorStreak === 0 && adapterWorld.stepErrors === 30, JSON.stringify({ last: adapterWorld.lastError, streak: adapterWorld.errorStreak, total: adapterWorld.stepErrors }));
  const before = adapterWorld.tick;
  adapterWorld.running = true;
  adapterWorld.stepOnce();
  check('B13 复位后同一实例可正常步进', adapterWorld.tick === before + 1, `tick ${before} → ${adapterWorld.tick}`);
  notes.push('B 段的异常由测试在 rt.step 边界注入，用于验证本项目的错误边界；不代表某个 behavior 在生产中抛过异常。');
  await adapterWorld.dispose?.();
}

// ── C HTTP 面 ───────────────────────────────────────────────────────────────
const port = 4182;
const base = `http://127.0.0.1:${port}`;
// --no-audit：本门的确认/撤销是脚本打的，不该混进工程根那份值班台账（审计由 verify-audit-journal.mjs 证）。
// --no-state：同理不写状态文件；重启留存由 verify-state-persistence.mjs 单独证，本门要的正是「干净起服」。
const server = spawn(process.execPath, ['serve.mjs', '--no-auto', '--no-audit', '--no-state', '--port', String(port)], { cwd: path.resolve('viewer'), stdio: ['ignore', 'pipe', 'pipe'] });
const serverLog = [];
server.stdout.on('data', d => serverLog.push(String(d)));
server.stderr.on('data', d => serverLog.push(String(d)));
try {
  let up = false;
  for (let i = 0; i < 250 && !up; i++) {
    try {
      up = (await fetch(`${base}/api/health`)).ok;
    } catch {
      await new Promise(r => setTimeout(r, 100));
    }
  }
  check('C1 服务已起', up, serverLog.join('').slice(-200));
  if (up) {
    const doc = await (await fetch(`${base}/api/alarms`)).json();
    check('C2 账本形状', doc.schema === 'digital-twin/sim-alarms@1' && ['critical', 'warning', 'info', 'unacked', 'acked', 'cleared'].every(k => typeof doc.counts[k] === 'number') && Array.isArray(doc.alarms) && Array.isArray(doc.history) && Array.isArray(doc.audit), JSON.stringify(doc.counts));
    const frame = await (await fetch(`${base}/api/frame`)).json();
    check('C3 聚合帧内告警即账本（同一份工作状态）', frame.alarms?.schema === 'digital-twin/sim-alarms@1' && Array.isArray(frame.alarms.audit), JSON.stringify(frame.alarms?.counts));
    const health = await (await fetch(`${base}/api/health`)).json();
    check('C4 健康检查暴露步进异常与告警计数', typeof health.stepErrors === 'number' && typeof health.errorStreak === 'number' && health.alarmCounts && typeof health.alarmCounts.unacked === 'number', JSON.stringify({ stepErrors: health.stepErrors, alarmCounts: health.alarmCounts }));
    const missing = await fetch(`${base}/api/alarms/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: '不存在的告警', owner: '值班甲' }) });
    const missingBody = await missing.json();
    check('C5 未知告警 400 结构化', missing.status === 400 && missingBody.code === 'ALARM_NOT_FOUND', `${missing.status} ${missingBody.code}`);
    const anon = await fetch(`${base}/api/alarms/unack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'x' }) });
    check('C6 缺署名 400', anon.status === 400 && (await anon.json()).code === 'ALARM_NOT_FOUND', anon.status);
    const badJson = await fetch(`${base}/api/alarms/ack`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '不是 JSON' });
    const badBody = await badJson.json();
    check('C7 非法 JSON 结构化拒绝', badJson.status === 400 && badBody.code === 'INVALID_JSON', `${badJson.status} ${badBody.code}`);
    const alive = await (await fetch(`${base}/api/health`)).json();
    check('C8 全程进程存活', alive.ok === true, 'running=' + alive.running);
  }
} finally {
  if (!server.killed) server.kill();
  await new Promise(resolve => {
    const timer = setTimeout(resolve, 3000);
    server.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

await writeFile('evidence/alarm-loop.json', JSON.stringify({ checks, notes, failures }, null, 2) + '\n');
console.log(`ALARM_LOOP_SUMMARY ${failures.length === 0 ? 'true' : 'false'} (${checks.length} 项，失败 ${failures.length} 项)`);
for (const f of failures) console.log('  · ' + f.name + ' → ' + f.detail);
process.exit(failures.length === 0 ? 0 : 1);
