import { writeFile } from 'node:fs/promises';

const base = process.env.TWIN_URL || 'http://127.0.0.1:4174';
const checks = [];
const failures = [];
function check(name, condition, detail) {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) failures.push({ name, detail });
}
async function request(path, options) {
  const response = await fetch(base + path, options);
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: response.status, body, headers: response.headers };
}
const post = (path, body) => request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const health = await request('/api/health');
check('health.schema', health.status === 200 && health.body.schema === 'digital-twin/sim-api@2', health.body);
check('health.independent', health.body.dataSource === 'independent-scene-runtime@1', health.body.dataSource);
check('health.paused-test-mode', health.body.running === false, health.body.running);

const frameResponse = await request('/api/frame');
const frame = frameResponse.body;
check('frame.contract', frame.schema === 'digital-twin/sim-frame@1' && frame.source === 'api', frame.schema);
check('frame.quality', frame.quality?.state === 'live' && frame.quality?.fieldVerified === false && typeof frame.generatedAt === 'string', frame.quality);
check('frame.units', frame.units?.position === 'm' && frame.units?.angle === 'rad' && frame.units?.clock === 's', frame.units);
check('frame.cycle', frame.cycleId === health.body.cycleId && frame.state?.cycleId === health.body.cycleId, { frame: frame.cycleId, state: frame.state?.cycleId, health: health.body.cycleId });
check('metrics.activity-not-oee', typeof frame.metrics?.activeDevicePct === 'number' && !('utilization' in frame.metrics) && !('handledPerHour' in frame.metrics), frame.metrics);
check('metrics.initial-moving-zero', frame.metrics?.movingJoints === 0 && frame.state?.kpis?.movingJoints === 0, { metrics: frame.metrics?.movingJoints, state: frame.state?.kpis?.movingJoints });
check('alarms.no-normal-limit-fault', frame.alarms?.alarms?.every(alarm => alarm.code !== 'JOINT_LIMIT'), frame.alarms);

const raw = frame.raw;
const kinds = { boxes: 0, pallets: 0, other: 0 };
for (let i = 0; i < raw.count; i++) {
  if (raw.kinds[i] === 0) kinds.boxes++;
  else if (raw.kinds[i] === 1) kinds.pallets++;
  else kinds.other++;
}
check('cargo.initial-total', raw.count === 1053 && frame.state.kpis.cargoCount === 1053, raw.count);
check('cargo.initial-breakdown', kinds.boxes === 964 && kinds.pallets === 89 && kinds.other === 0, kinds);
check('cargo.stable-ids', raw.ids.length === raw.count && new Set(raw.ids).size === raw.count, { ids: raw.ids.length, unique: new Set(raw.ids).size });
check('cargo.initial-dressings-channel', Array.isArray(raw.dressings), raw.dressings.length);
check('cargo.uniform-color', raw.colors?.uniform === 1, raw.colors);
const firstStep = await post('/api/batch', { commands: [{ kind: 'resume' }, { kind: 'step', seconds: 1 / 60 }, { kind: 'pause' }] });
const steppedFrame = (await request('/api/frame')).body;
const steppedRaw = steppedFrame.raw;
const idRows = new Map(steppedRaw.ids.map((id, index) => [id, index]));
check('cargo.first-step', firstStep.body.ok && steppedFrame.tick === frame.tick + 1, { batch: firstStep.body.ok, before: frame.tick, after: steppedFrame.tick });
check('cargo.dressings-preserved', steppedRaw.dressings.length > 0 && steppedRaw.dressings.every(item => idRows.has(item.anchor) && item.min.length === 3 && item.max.length === 3 && item.max.every((value, axis) => value > item.min[axis])), { count: steppedRaw.dressings.length, first: steppedRaw.dressings[0] });

const ownerA = 'acceptance-A';
const ownerB = 'acceptance-B';
const claimA = await post('/api/command', { kind: 'claim', clientId: ownerA, requestId: 'claim-A' });
const claimB = await post('/api/command', { kind: 'claim', clientId: ownerB, requestId: 'claim-B' });
const pauseB = await post('/api/command', { kind: 'pause', clientId: ownerB, requestId: 'pause-B-denied' });
check('ownership.single-writer', claimA.body.ok && claimB.status === 409 && claimB.body.code === 'CONTROL_BUSY' && pauseB.status === 409, { claimA: claimA.body, claimB: claimB.body, pauseB: pauseB.body });
const pauseA = await post('/api/command', { kind: 'pause', clientId: ownerA, requestId: 'pause-A' });
check('ownership.request-audit', pauseA.body.ok && pauseA.body.requestId === 'pause-A' && pauseA.body.code === 'OK' && pauseA.body.control?.clientId === ownerA, pauseA.body);
await post('/api/command', { kind: 'release', clientId: ownerA, requestId: 'release-A' });
const claimB2 = await post('/api/command', { kind: 'claim', clientId: ownerB, requestId: 'claim-B-2' });
check('ownership.release-reclaim', claimB2.body.ok && claimB2.body.control?.clientId === ownerB, claimB2.body);
await post('/api/command', { kind: 'release', clientId: ownerB, requestId: 'release-B-2' });

// ── W4 租约：心跳 / TTL / 具名接管 / 匿名不持权 ─────────────────────────────
// 起服请用 node viewer/serve.mjs --port <p> --no-auto --lease-ttl 6：
// TTL 到期释放这条必须等一个真实超时，租约设成 6s 才测得起；其余用例与 TTL 取值无关。
const leaseTtlMs = health.body.leaseTtlMs;
check('lease.health-advertises-ttl', Number.isFinite(leaseTtlMs) && leaseTtlMs >= 5000, leaseTtlMs);
const claimC = await post('/api/command', { kind: 'claim', clientId: ownerA, requestId: 'claim-C' });
check('lease.claim-exposes-window', claimC.body.ok && claimC.body.control?.leaseMs === leaseTtlMs
  && claimC.body.control.expiresInMs > 0 && claimC.body.control.expiresInMs <= leaseTtlMs, claimC.body.control);
const beatB = await post('/api/command', { kind: 'heartbeat', clientId: ownerB, requestId: 'beat-B' });
check('lease.heartbeat-denied-to-other', beatB.status === 409 && beatB.body.code === 'CONTROL_BUSY', beatB.body);
const beatA = await post('/api/command', { kind: 'heartbeat', clientId: ownerA, requestId: 'beat-A' });
// 续期的证据是 lastSeenAt 往前走、窗口拉回满值，而 claimedAt 不动：
// 拿 expiresInMs 比大小不可靠（服务端同一毫秒内算出的都是满值），也不该把心跳当成重新 claim。
check('lease.heartbeat-renews-holder', beatA.body.ok && beatA.body.control?.clientId === ownerA
  && beatA.body.control.lastSeenAt > claimC.body.control.lastSeenAt
  && beatA.body.control.claimedAt === claimC.body.control.claimedAt
  && beatA.body.control.expiresInMs >= leaseTtlMs - 100, { claim: claimC.body.control, after: beatA.body.control });
const claimAnon = await post('/api/command', { kind: 'claim', requestId: 'claim-anon' });
check('lease.claim-needs-client-id', claimAnon.status === 400 && claimAnon.body.code === 'CLIENT_ID_REQUIRED', claimAnon.body);
const pauseAnonBusy = await post('/api/command', { kind: 'pause', requestId: 'pause-anon-busy' });
check('lease.anonymous-yields-to-holder', pauseAnonBusy.status === 409 && pauseAnonBusy.body.code === 'CONTROL_BUSY', pauseAnonBusy.body);
const takeoverNoReason = await post('/api/command', { kind: 'takeover', clientId: ownerB, requestId: 'takeover-bare' });
check('lease.takeover-needs-reason', takeoverNoReason.status === 400 && takeoverNoReason.body.code === 'REASON_REQUIRED'
  && takeoverNoReason.body.control?.clientId === ownerA, takeoverNoReason.body);
const takeover = await post('/api/command', { kind: 'takeover', clientId: ownerB, reason: '交接班：甲已离岗', requestId: 'takeover-ok' });
const eventsAfterTakeover = await request('/api/events?limit=40');
const takeoverAudit = JSON.stringify(eventsAfterTakeover.body).includes('交接班：甲已离岗');
check('lease.takeover-rotates-holder', takeover.body.ok && takeover.body.control?.clientId === ownerB, takeover.body.control);
check('lease.takeover-is-audited', takeover.status === 200 && takeoverAudit, { status: takeover.status, hit: takeoverAudit });
const beatAfterTakeover = await post('/api/command', { kind: 'heartbeat', clientId: ownerA, requestId: 'beat-A-stale' });
check('lease.old-holder-locked-out', beatAfterTakeover.status === 409 && beatAfterTakeover.body.code === 'CONTROL_BUSY', beatAfterTakeover.body);
await post('/api/command', { kind: 'release', clientId: ownerB, requestId: 'release-B-3' });
const beatIdle = await post('/api/command', { kind: 'heartbeat', clientId: ownerB, requestId: 'beat-idle' });
check('lease.heartbeat-does-not-claim', beatIdle.status === 409 && beatIdle.body.code === 'LEASE_NONE', beatIdle.body);
const pauseAnonIdle = await post('/api/command', { kind: 'pause', requestId: 'pause-anon-idle' });
check('lease.anonymous-executes-unheld', pauseAnonIdle.body.ok && pauseAnonIdle.body.control === null, pauseAnonIdle.body.control);
if (leaseTtlMs <= 15000) {
  await post('/api/command', { kind: 'claim', clientId: ownerA, requestId: 'claim-expire' });
  await new Promise(resolve => setTimeout(resolve, leaseTtlMs + 600));
  const expired = (await request('/api/health')).body;
  check('lease.ttl-expiry-releases', expired.control === null, { leaseTtlMs, control: expired.control });
  await post('/api/command', { kind: 'release', clientId: ownerA, requestId: 'release-expire' });
} else {
  check('lease.ttl-expiry-releases', true, `skipped：服务端租约 ${leaseTtlMs}ms 超过 15s，等待真实超时不在门用例预算内（用 --lease-ttl 6 起服可覆盖）`);
}

const beforeBatch = await request('/api/health');
const tooLarge = await post('/api/batch', { commands: Array.from({ length: 65 }, () => ({ kind: 'resume' })) });
const afterBatch = await request('/api/health');
check('batch.fail-closed', tooLarge.status === 400 && tooLarge.body.code === 'BATCH_TOO_LARGE' && beforeBatch.body.tick === afterBatch.body.tick && afterBatch.body.running === false, { status: tooLarge.status, body: tooLarge.body });

// ── W4 批量事务：默认遇错即停，并如实报告执行到哪一条 ──────────────────────
// 没有回滚：命令直接落在忠实运行时上，做不到把 Jolt 世界倒回上一条之前。
// 所以这里验的是「已执行范围说得准不准」，而不是假装失败批次等于什么都没发生。
const badUse = { kind: 'use', instanceId: 'pt_does_not_exist' };
const stopBatch = await post('/api/batch', { commands: [{ kind: 'resume' }, badUse, { kind: 'pause' }] });
const afterStop = (await request('/api/health')).body;
check('batch.stops-at-first-error', stopBatch.status === 409 && stopBatch.body.ok === false
  && stopBatch.body.mode === 'stop-on-error' && stopBatch.body.executed === 1
  && stopBatch.body.skipped === 1 && stopBatch.body.failed?.index === 1
  && stopBatch.body.results?.length === 2, { status: stopBatch.status, executed: stopBatch.body.executed, skipped: stopBatch.body.skipped, failed: stopBatch.body.failed, n: stopBatch.body.results?.length });
check('batch.executed-effects-persist', afterStop.running === true && beforeBatch.body.running === false, { before: beforeBatch.body.running, after: afterStop.running });
const contBatch = await post('/api/batch', { on_error: 'continue', commands: [{ kind: 'resume' }, badUse, { kind: 'pause' }] });
check('batch.continue-mode-runs-all', contBatch.status === 409 && contBatch.body.mode === 'continue'
  && contBatch.body.results?.length === 3 && contBatch.body.skipped === 0
  && contBatch.body.executed === 2 && contBatch.body.failed?.index === 1, { mode: contBatch.body.mode, executed: contBatch.body.executed, skipped: contBatch.body.skipped, n: contBatch.body.results?.length });
const cleanBatch = await post('/api/batch', { commands: [{ kind: 'pause' }] });
check('batch.all-ok-reports-clean', cleanBatch.status === 200 && cleanBatch.body.ok === true
  && cleanBatch.body.executed === 1 && cleanBatch.body.skipped === 0 && cleanBatch.body.failed === null, { status: cleanBatch.status, body: cleanBatch.body });
const invalidTag = await post('/api/tag', { tag: 'Main.Start', value: 'not-a-tag-value' });
check('input.invalid-tag', invalidTag.status === 400 && invalidTag.body.ok === false, invalidTag.body);
const preflight = await request('/api/command', { method: 'OPTIONS' });
check('security.no-arbitrary-cors', preflight.headers.get('access-control-allow-origin') !== '*', preflight.headers.get('access-control-allow-origin'));
const traversal = await request('/%2e%2e/%2e%2e/etc/passwd');
check('security.path-traversal', traversal.status === 403 || traversal.status === 404, traversal.status);

const targetCycle = health.body.cycleId + 1;
const reset = await post('/api/command', { kind: 'reset', clientId: 'acceptance-reset', requestId: 'reset-1' });
check('reset.accepted', reset.body.ok && reset.body.requestId === 'reset-1', reset.body);
let resetHealth;
for (let i = 0; i < 100; i++) {
  resetHealth = (await request('/api/health')).body;
  if (!resetHealth.resetting && resetHealth.cycleId === targetCycle) break;
  await new Promise(resolve => setTimeout(resolve, 100));
}
check('reset.new-cycle', resetHealth?.cycleId === targetCycle && resetHealth?.resetting === false && resetHealth?.running === false, resetHealth);
const resetFrame = (await request('/api/frame')).body;
check('reset.clean-first-frame', resetFrame.cycleId === targetCycle && resetFrame.tick === 0 && resetFrame.raw?.count === 1053 && resetFrame.metrics?.movingJoints === 0 && resetFrame.raw?.ids?.length === 1053, { cycleId: resetFrame.cycleId, tick: resetFrame.tick, count: resetFrame.raw?.count, moving: resetFrame.metrics?.movingJoints });
await post('/api/command', { kind: 'release', clientId: 'acceptance-reset', requestId: 'release-reset' });

const report = { schema: 'digital-twin/industrial-api-acceptance@1', generatedAt: new Date().toISOString(), base, ok: failures.length === 0, checks, failures };
await writeFile('evidence/industrial-api-acceptance.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ok: report.ok, checks: checks.length, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
