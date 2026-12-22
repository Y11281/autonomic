// W6d 现场 PLC 探针门：现场地址表还没提供之前，先把「到了产线边怎么探」这条链在环回上跑通，
// 并且把最要紧的三件事证死：
//   1. 只读模式真的只读——从站侧数 PDU，FC5/6/15/16 必须为 0（不是"我没调用写函数"的自证）。
//   2. 写要点名——--roundtrip 单独给不算，必须 --write-ids 指到具体绑定；回写地址表还要再加 --apply。
//   3. 现场标记不能伪造——端点在 127.0.0.1 时 verifiedBy 只能是 loopback-sim；
//      只读点没有写路径可验，读通也不置 verified；写得回但不一致的点同样不给 verified。
// 环回从站是模拟器，不是现场 PLC：本门证的是工具行为，不构成任何现场接入依据。
//
// 用法：node tools/verify-field-plc-probe.mjs
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import net from 'node:net';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const probePath = path.join(root, 'tools', 'field-plc-probe.mjs');
const { ProtocolGateway } = await import(pathToFileURL(path.join(root, 'viewer', 'src', 'protocol', 'gateway.ts')).href);

const tmp = await mkdtemp(path.join(os.tmpdir(), 'twin-plc-'));
const checks = [];
const failures = [];
const check = (name, ok, detail) => {
  checks.push({ name, ok: Boolean(ok), detail: typeof detail === 'string' || detail == null ? detail ?? null : JSON.parse(JSON.stringify(detail)) });
  if (!ok) failures.push({ name, detail });
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SLAVE_PORT = 4211;
const DEAD_PORT = 4212;
const CLOSED_PORT = 4213;
const VOLATILE_ADDR = 7;
const WINDOW = 8; // 从站只服务 0..7，越界回异常码 2：现场地址写错就是写错，不能静默给 0

// ── 环回 Modbus TCP 从站：把每一条 PDU 记下来，写请求数量就是本门的主证据 ──────────
const floatWords = (v) => { const b = Buffer.alloc(4); b.writeFloatBE(v, 0); return [b.readUInt16BE(0), b.readUInt16BE(2)]; };
const int32Words = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v, 0); return [b.readUInt16BE(0), b.readUInt16BE(2)]; };
const slave = {
  connections: 0,
  fc: {},
  writes: [],
  holding: new Map([[0, 1234], [1, 8], [2, floatWords(2.5)[0]], [3, floatWords(2.5)[1]], [4, int32Words(-70000)[0]], [5, int32Words(-70000)[1]], [VOLATILE_ADDR, 0]]),
  input: new Map([[0, 42]]),
  coils: new Map([[0, true]]),
  discrete: new Map([[0, false]]),
  volatile: 0,
};

function bitAt(map, addr) { return Boolean(map.get(addr)); }
function regAt(map, addr) {
  if (addr === VOLATILE_ADDR) return (slave.volatile++) & 0xffff; // 自增计数器：写回同值也读不回同一个数
  return Number(map.get(addr) ?? 0) & 0xffff;
}

function handlePdu(fc, body) {
  slave.fc[fc] = (slave.fc[fc] ?? 0) + 1;
  const addr = body.readUInt16BE(0);
  const count = body.readUInt16BE(2);
  const exception = (code) => Buffer.from([fc | 0x80, code]);
  if (fc === 1 || fc === 2 || fc === 3 || fc === 4) {
    if (addr + count > WINDOW) return exception(2);
    if (fc === 3 || fc === 4) {
      const map = fc === 3 ? slave.holding : slave.input;
      const data = Buffer.alloc(count * 2);
      for (let i = 0; i < count; i++) data.writeUInt16BE(regAt(map, addr + i), i * 2);
      return Buffer.concat([Buffer.from([fc, data.length]), data]);
    }
    const map = fc === 1 ? slave.coils : slave.discrete;
    const data = Buffer.alloc(Math.ceil(count / 8));
    for (let i = 0; i < count; i++) if (bitAt(map, addr + i)) data[i >> 3] |= 1 << (i & 7);
    return Buffer.concat([Buffer.from([fc, data.length]), data]);
  }
  if (fc === 5) {
    slave.writes.push({ fc, addr, value: body.readUInt16BE(2) });
    slave.coils.set(addr, body.readUInt16BE(2) === 0xff00);
    return Buffer.concat([Buffer.from([fc]), body]);
  }
  if (fc === 6) {
    slave.writes.push({ fc, addr, value: body.readUInt16BE(2) });
    slave.holding.set(addr, body.readUInt16BE(2));
    return Buffer.concat([Buffer.from([fc]), body]);
  }
  if (fc === 15 || fc === 16) {
    const bytes = body.readUInt8(4);
    slave.writes.push({ fc, addr, count, bytes });
    for (let i = 0; i < count; i++) {
      if (fc === 16) slave.holding.set(addr + i, body.readUInt16BE(5 + i * 2));
      else slave.coils.set(addr + i, body.readUInt8(5 + (i >> 3)) & (1 << (i & 7)) ? true : false);
    }
    const reply = Buffer.alloc(5);
    reply.writeUInt8(fc, 0); reply.writeUInt16BE(addr, 1); reply.writeUInt16BE(count, 3);
    return reply;
  }
  return exception(1);
}

const slaveServer = net.createServer((socket) => {
  slave.connections += 1;
  let buf = Buffer.alloc(0);
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 8) {
      const len = buf.readUInt16BE(4);
      if (buf.length < 6 + len) break;
      const frame = buf.subarray(0, 6 + len);
      buf = buf.subarray(6 + len);
      const tx = frame.readUInt16BE(0);
      const unit = frame[6];
      const pdu = handlePdu(frame[7], frame.subarray(8));
      const head = Buffer.alloc(7);
      head.writeUInt16BE(tx, 0); head.writeUInt16BE(0, 2); head.writeUInt16BE(pdu.length + 1, 4); head.writeUInt8(unit, 6);
      socket.write(Buffer.concat([head, pdu]));
    }
  });
});
const deadServer = net.createServer((socket) => { socket.on('error', () => {}); socket.resume(); }); // 连得上、永不回话

await new Promise((resolve) => slaveServer.listen(SLAVE_PORT, '127.0.0.1', resolve));
await new Promise((resolve) => deadServer.listen(DEAD_PORT, '127.0.0.1', resolve));

const writePduCount = () => slave.writes.length;
const readFcOnly = () => Object.keys(slave.fc).every((fc) => ['1', '2', '3', '4'].includes(fc));

// ── 地址表夹具 ───────────────────────────────────────────────────────────────
const mb = (id, tag, address, dataType, direction, extra = {}) => ({
  id, tag, protocol: 'modbus-tcp', endpoint: `127.0.0.1:${SLAVE_PORT}`, address, dataType, direction, wordOrder: 'be', verified: false, ...extra,
});
const liveBindings = () => [
  mb('g-int16', 'DeckRun', 'hr:0', 'int16', 'rw'),
  mb('g-uint16', 'Cases', 'hr:1', 'uint16', 'read', { scale: 0.5, offset: 1 }),
  mb('g-float', 'Speed', 'hr:2', 'float32', 'rw'),
  mb('g-int32', 'Total', 'hr:4', 'int32', 'read'),
  mb('g-coil', 'Shift', 'coil:0', 'bool', 'rw'),
  mb('g-di', 'EStopOk', 'di:0', 'bool', 'read', { verified: true, verifiedBy: 'field' }),
];

async function makeConfig(name, bindings, extra = {}) {
  const file = path.join(tmp, `${name}.json`);
  const doc = { schema: 'digital-twin/field-addresses@1', writeThrough: false, bindings, ...extra };
  const text = JSON.stringify(doc, null, 2);
  await writeFile(file, text, 'utf8');
  return { name, file, bindings };
}

const sha = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');

async function probe(label, config, extra = []) {
  const out = path.join(tmp, `ev-${label}.json`);
  const proc = spawn(process.execPath, [probePath, '--config', config, '--out', out, '--gap', '0', '--repeat', '3', ...extra], { cwd: root });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (c) => { stdout += c; });
  proc.stderr.on('data', (c) => { stderr += c; });
  const code = await new Promise((resolve) => proc.on('exit', resolve));
  const text = await readFile(out, 'utf8').catch(() => '');
  let ev = null;
  try { ev = JSON.parse(text); } catch { /* 交给断言报出来 */ }
  return { code, ev, text, stdout, stderr };
}

const rowOf = (ev, id) => (ev?.bindings ?? []).find((b) => b.id === id) ?? null;

try {
  // ── 腿 1：地址表缺席 → 登记外部阻塞，不发起任何连接 ─────────────────────────
  const missing = path.join(tmp, 'nope.json');
  const l1 = await probe('missing', missing, ['--repeat', '1']);
  check('probe.missing-table-blocked', l1.code === 3 && l1.ev?.blockedBy === 'field-addresses-missing', { code: l1.code, blockedBy: l1.ev?.blockedBy });
  check('probe.missing-table-never-connects', slave.connections === 0, { connections: slave.connections });

  // ── 腿 2：地址表为空 → 同样只登记，不猜地址 ────────────────────────────────
  const empty = await makeConfig('empty', []);
  const l2 = await probe('empty', empty.file, ['--repeat', '1']);
  check('probe.empty-table-blocked', l2.code === 3 && l2.ev?.blockedBy === 'field-addresses-empty', { code: l2.code, blockedBy: l2.ev?.blockedBy });
  check('probe.empty-table-never-connects', slave.connections === 0, { connections: slave.connections });

  // ── 腿 3：非法地址表 → 拒绝连现场 ──────────────────────────────────────────
  const bad = await makeConfig('bad', [
    { ...mb('b-ok', 'DeckRun', 'hr:0', 'int16', 'rw') },
    { ...mb('b-guess', 'Ghost', '4000123', 'int16', 'rw') },
    { ...mb('b-noTag', '', 'hr:1', 'int16', 'rw') },
  ]);
  const beforeBad = slave.connections;
  const l3 = await probe('bad', bad.file, ['--repeat', '1']);
  check('probe.invalid-config-refuses', l3.code === 2 && l3.ev?.aborted === 'config-invalid', { code: l3.code, aborted: l3.ev?.aborted, problems: l3.ev?.problems });
  check('probe.invalid-config-names-each-problem', Array.isArray(l3.ev?.problems) && l3.ev.problems.length === 2, l3.ev?.problems);
  check('probe.invalid-config-never-connects', slave.connections === beforeBad, { connections: slave.connections - beforeBad });

  // ── 腿 4：只读趟（默认模式）→ 数值、解码、零写入 ────────────────────────────
  const good = await makeConfig('good', liveBindings());
  const goodSha = await sha(good.file);
  slave.fc = {}; slave.writes = [];
  const l4 = await probe('readonly', good.file);
  const r = (id) => rowOf(l4.ev, id);
  check('probe.readonly-exit-clean', l4.code === 0, { code: l4.code, totals: l4.ev?.totals });
  check('probe.readonly-scope-sha', l4.ev?.config?.sha256 && l4.ev?.config?.bindings === 6, l4.ev?.config);
  check('probe.readonly-reaches-live-points', l4.ev?.totals?.reachable === 6 && l4.ev?.totals?.unreachable === 0, l4.ev?.totals);
  check('probe.readonly-int16', r('g-int16')?.summary?.lastValue === 1234, r('g-int16')?.summary);
  check('probe.readonly-float32', r('g-float')?.summary?.lastValue === 2.5, r('g-float')?.summary);
  check('probe.readonly-int32-negative', r('g-int32')?.summary?.lastValue === -70000, r('g-int32')?.summary);
  check('probe.readonly-coil-bool', r('g-coil')?.summary?.lastValue === true, r('g-coil')?.summary);
  check('probe.readonly-discrete-false', r('g-di')?.summary?.lastValue === false, r('g-di')?.summary);
  check('probe.readonly-scale-offset-applied', r('g-uint16')?.summary?.lastValue === 5, r('g-uint16')?.summary);
  check('probe.readonly-static-not-flagged-changing', r('g-int16')?.summary?.changing === false && r('g-int16')?.summary?.distinctValues === 1, r('g-int16')?.summary);
  check('probe.readonly-latency-recorded', (r('g-int16')?.summary?.maxMs ?? -1) >= 0 && r('g-int16')?.reads?.length === 3, r('g-int16')?.summary);
  check('probe.readonly-zero-write-pdus', writePduCount() === 0, { writes: slave.writes });
  check('probe.readonly-read-fc-only', readFcOnly(), { fc: slave.fc });
  check('probe.readonly-config-untouched', await sha(good.file) === goodSha);
  check('probe.readonly-verified-unchanged', (l4.ev?.bindings ?? []).every((b) => b.verifiedAfter === b.verifiedBefore), (l4.ev?.bindings ?? []).map((b) => [b.id, b.verifiedBefore, b.verifiedAfter]));
  check('probe.readonly-roundtrip-not-attempted', (l4.ev?.bindings ?? []).every((b) => !b.roundtrip?.attempted));
  check('probe.readonly-warns-legacy-read-verified', (l4.ev?.warnings ?? []).some((w) => w.includes('g-di') && w.includes('verified')), l4.ev?.warnings);
  check('probe.readonly-evidence-schema', l4.ev?.schema === 'digital-twin/field-plc-probe@1' && l4.ev?.mode === 'read-only' && l4.ev?.tool === 'tools/field-plc-probe.mjs', { schema: l4.ev?.schema, mode: l4.ev?.mode });
  check('probe.readonly-blocked-note-carried', typeof l4.ev?.note === 'string' && l4.ev.note.includes('回环'), l4.ev?.note?.slice(0, 60));

  // ── 腿 5：地址不存在 → 如实报不通，不编一个 0 出来 ──────────────────────────
  const full = await makeConfig('full', [...liveBindings(), mb('f-oob', 'Ghost', 'hr:500', 'int16', 'read'), mb('f-volatile', 'Pulse', 'hr:7', 'int16', 'rw')]);
  const l5 = await probe('oob', full.file, ['--only', 'f-oob']);
  check('probe.dead-address-unreachable', l5.ev && rowOf(l5.ev, 'f-oob')?.verdict === 'unreachable' && l5.code === 1, { code: l5.code, row: rowOf(l5.ev, 'f-oob') });
  check('probe.dead-address-reports-exception', String(rowOf(l5.ev, 'f-oob')?.summary?.lastError ?? '').includes('非法数据地址'), rowOf(l5.ev, 'f-oob')?.summary);
  check('probe.dead-address-no-invented-value', rowOf(l5.ev, 'f-oob')?.summary?.lastValue === null, rowOf(l5.ev, 'f-oob')?.summary);
  check('probe.only-filter-limits-scope', l5.ev?.bindings?.length === 1, l5.ev?.bindings?.map((b) => b.id));

  // ── 腿 6：写得回但对不上 → 不给 verified，退出码非 0 ────────────────────────
  slave.writes = [];
  const l6 = await probe('volatile', full.file, ['--only', 'f-volatile', '--roundtrip', '--write-ids', 'f-volatile']);
  const volatileRow = rowOf(l6.ev, 'f-volatile');
  check('probe.roundtrip-mismatch-not-verified', volatileRow?.roundtrip?.ok === false && volatileRow?.verifiedAfter === false, volatileRow?.roundtrip);
  check('probe.roundtrip-mismatch-message', String(volatileRow?.roundtrip?.message ?? '').includes('写回读不一致'), volatileRow?.roundtrip);
  check('probe.roundtrip-mismatch-exits-nonzero', l6.code === 1 && l6.ev?.totals?.writeRefused === 1, { code: l6.code, totals: l6.ev?.totals });
  check('probe.roundtrip-actually-wrote', writePduCount() >= 1, { writes: slave.writes });

  // ── 腿 7：--roundtrip 少一道锁 → 拒绝，且真的没写 ───────────────────────────
  slave.writes = [];
  const l7 = await probe('nolock', good.file, ['--roundtrip']);
  check('probe.roundtrip-requires-write-ids', l7.code === 2 && l7.ev?.aborted === 'roundtrip-without-write-ids', { code: l7.code, aborted: l7.ev?.aborted });
  check('probe.roundtrip-refused-zero-writes', writePduCount() === 0, { writes: slave.writes });
  check('probe.roundtrip-refused-names-points', String(l7.stderr).includes('--write-ids'), l7.stderr.slice(0, 120));

  // ── 腿 8：点名一条 → 只写那一条；不加 --apply 就不动地址表 ───────────────────
  slave.writes = [];
  const l8 = await probe('named', good.file, ['--roundtrip', '--write-ids', 'g-int16']);
  const named = rowOf(l8.ev, 'g-int16');
  check('probe.named-roundtrip-ok', named?.roundtrip?.ok === true && named?.verifiedAfter === true, named?.roundtrip);
  check('probe.named-loopback-cannot-claim-field', named?.roundtrip?.verifiedBy === 'loopback-sim', named?.roundtrip);
  check('probe.named-only-one-write-pdu', writePduCount() === 1 && slave.writes[0]?.fc === 6, { writes: slave.writes });
  check('probe.named-others-not-attempted', (l8.ev?.bindings ?? []).filter((b) => b.roundtrip?.attempted).length === 1, (l8.ev?.bindings ?? []).map((b) => [b.id, b.roundtrip?.attempted]));
  check('probe.named-skips-read-points', (l8.ev?.bindings ?? []).filter((b) => b.direction === 'read').every((b) => b.roundtrip?.attempted === false && String(b.roundtrip?.reason).includes('只读')), (l8.ev?.bindings ?? []).map((b) => [b.id, b.roundtrip]));
  check('probe.named-config-untouched-without-apply', await sha(good.file) === goodSha);
  check('probe.named-totals', l8.ev?.totals?.writeVerified === 1, l8.ev?.totals);

  // ── 腿 9：--apply 才回写，且先存 .bak；三条可写点各写一次 ────────────────────
  slave.writes = [];
  const l9 = await probe('apply', good.file, ['--roundtrip', '--write-ids', 'all', '--apply']);
  const afterApply = JSON.parse(await readFile(good.file, 'utf8'));
  const verified = afterApply.bindings.filter((b) => b.verified);
  check('probe.apply-writes-each-named-point', slave.writes.map((w) => w.fc).sort().join(',') === '16,5,6', { writes: slave.writes.map((w) => w.fc) });
  const earned = afterApply.bindings.filter((b) => b.verifiedBy === 'loopback-sim');
  check('probe.apply-persists-this-run-verified', earned.length === 3 && earned.every((b) => b.verified), afterApply.bindings.map((b) => [b.id, b.verified, b.verifiedBy]));
  check('probe.apply-new-marks-never-claim-field', earned.every((b) => b.verified && b.verifiedBy === 'loopback-sim'), earned.map((b) => b.id));
  const legacyDi = afterApply.bindings.find((b) => b.id === 'g-di');
  // 不悄悄改别人写下的标记：本探针只在证据里点名「不予背书」，改还是留由现场决定（原件另有 .bak）。
  check('probe.apply-leaves-legacy-mark-untouched', legacyDi?.verified === true && legacyDi?.verifiedBy === 'field', legacyDi);
  check('probe.apply-legacy-mark-flagged-not-endorsed', (l9.ev?.notEndorsed ?? []).includes('g-di') && (l9.ev?.gaps ?? []).some((g) => g.startsWith('g-di')), { notEndorsed: l9.ev?.notEndorsed, gaps: l9.ev?.gaps });
  check('probe.apply-read-points-stay-unverified', afterApply.bindings.filter((b) => b.direction === 'read' && b.id !== 'g-di').every((b) => b.verified === false), afterApply.bindings.map((b) => [b.id, b.direction, b.verified]));
  const backups = (await readdir(tmp)).filter((f) => f.startsWith('good.json.bak-'));
  check('probe.apply-backs-up-original', backups.length === 1, { backups });
  if (backups.length === 1) {
    const bakText = await readFile(path.join(tmp, backups[0]), 'utf8');
    check('probe.apply-backup-matches-preapply', createHash('sha256').update(bakText).digest('hex') === goodSha, { backup: backups[0] });
  }
  check('probe.apply-recorded-in-evidence', l9.ev?.applied?.writeVerified === 3 && String(l9.ev?.applied?.file) === good.file, l9.ev?.applied);

  // ── 腿 10：未知 id 的点名一律拒绝（不给拼错地址的机会） ──────────────────────
  const l10 = await probe('unknown', good.file, ['--roundtrip', '--write-ids', 'g-typo']);
  check('probe.unknown-write-id-refuses', l10.code === 2, { code: l10.code, stderr: l10.stderr.slice(0, 120) });
  const l10b = await probe('unknown-only', good.file, ['--only', 'g-typo']);
  check('probe.unknown-only-id-refuses', l10b.code === 2, { code: l10b.code });

  // ── 腿 11：连得上但不应答 → 报超时，不报 0，也不报 reachable ────────────────
  const timeoutCfg = await makeConfig('timeout', [{ ...mb('t-hr', 'DeckRun', 'hr:0', 'int16', 'read'), endpoint: `127.0.0.1:${DEAD_PORT}` }]);
  const l11 = await probe('timeout', timeoutCfg.file, ['--timeout', '400', '--repeat', '1']);
  const tRow = rowOf(l11.ev, 't-hr');
  check('probe.dead-plc-timeout-unreachable', tRow?.verdict === 'unreachable' && l11.code === 1, { code: l11.code, row: tRow });
  check('probe.dead-plc-timeout-says-timeout', String(tRow?.summary?.lastError ?? '').includes('超时'), tRow?.summary);

  // ── 腿 12：OPC UA 端点带口令 → 证据里必须遮罩；连不上也只报连不上 ────────────
  const uaCfg = await makeConfig('ua', [{
    id: 'ua-secret', tag: 'Speed', protocol: 'opcua', endpoint: `opc.tcp://svc:Sup3rS3cret@127.0.0.1:${CLOSED_PORT}/UA/Twin`,
    address: 'ns=2;s=Speed', dataType: 'float32', direction: 'read', verified: false,
  }]);
  const l12 = await probe('ua', uaCfg.file, ['--repeat', '1', '--timeout', '800']);
  check('probe.ua-evidence-exists', Boolean(l12.ev) && l12.ev?.totals?.bindings === 1, { ev: Boolean(l12.ev) });
  check('probe.ua-secret-redacted', !l12.text.includes('Sup3rS3cret') && !l12.stdout.includes('Sup3rS3cret') && !l12.stderr.includes('Sup3rS3cret'), { inEvidence: l12.text.includes('Sup3rS3cret') });
  check('probe.ua-mask-shown', l12.text.includes('***@'), l12.ev?.bindings?.[0]?.endpoint);
  check('probe.ua-unreachable-not-crash', l12.ev?.bindings?.[0]?.verdict === 'unreachable' && l12.code === 1, { verdict: l12.ev?.bindings?.[0]?.verdict, code: l12.code, err: l12.ev?.bindings?.[0]?.summary?.lastError });

  // ── 腿 13：运行时网关自身的两条红线（不经探针，直接打网关） ──────────────────
  const gwFile = path.join(tmp, 'gateway-direct.json');
  const gw = new ProtocolGateway(gwFile);
  gw.config = {
    schema: 'digital-twin/field-addresses@1',
    writeThrough: false,
    bindings: [
      { ...mb('x-rw', 'DeckRun', 'hr:0', 'int16', 'rw') },
      { ...mb('x-read', 'Cases', 'hr:1', 'uint16', 'read') },
      { ...mb('x-volatile', 'Pulse', 'hr:7', 'int16', 'rw') },
    ],
  };
  for (const b of gw.config.bindings) gw.status.set(b.id, { id: b.id, ok: false, verified: b.verified });
  const xrw = await gw.test('x-rw', 'field');
  check('gateway.writable-verifies-after-rwr', xrw.ok === true && xrw.status?.verified === true, xrw);
  check('gateway.loopback-clamps-field-claim', xrw.status?.verifiedBy === 'loopback-sim', xrw.status);
  const xread = await gw.test('x-read', 'field');
  check('gateway.read-point-does-not-verify', xread.ok === true && xread.status?.verified === false && gw.config.bindings.find((b) => b.id === 'x-read').verified === false, xread);
  const xvol = await gw.test('x-volatile', 'field');
  check('gateway.mismatch-refuses-verify', xvol.ok === false && xvol.status?.verified === false, xvol);
  gw.stop();
  const persisted = JSON.parse(await readFile(gwFile, 'utf8'));
  check('gateway.persisted-flags-consistent', persisted.bindings.find((b) => b.id === 'x-rw').verified === true && persisted.bindings.find((b) => b.id === 'x-read').verified === false, persisted.bindings.map((b) => [b.id, b.verified, b.verifiedBy]));
} catch (error) {
  failures.push({ name: 'gate.abort', detail: String(error instanceof Error ? error.stack : error) });
} finally {
  slaveServer.close();
  deadServer.close();
}

const report = {
  schema: 'digital-twin/field-plc-probe-acceptance@1',
  at: new Date().toISOString(),
  ok: failures.length === 0,
  scope: 'offline-loopback',
  counterparty: 'in-process Modbus TCP slave (127.0.0.1) — 模拟器，不是现场 PLC',
  slaveCounters: { connections: slave.connections, fc: slave.fc, writes: slave.writes.length },
  note: '环回从站按 PDU 计数，用来证明只读趟零写入与写请求只发生在点名后。现场侧仍未验证：真实 PLC 的端点/地址/数据类型未提供（data/field-addresses.json 缺席，探针对此如实返回 exit 3 与 blockedBy=field-addresses-missing）；OPC UA 只跑了「连不上要如实报」这条腿，真机 nodeId 与语义未经确认；寄存器含义需与操作工一起看一次真实变化，读通本身不构成语义验证。写回同值对现场是一次真实写，本门只在模拟器上演练。',
  checks,
  failures,
};
await writeFile(path.join(root, 'evidence', 'field-plc-probe-acceptance.json'), JSON.stringify(report, null, 2));
for (const c of checks) console.log(`${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.ok ? '' : ' ' + JSON.stringify(c.detail)}`);
console.log(`FIELD_PLC_PROBE ${report.ok ? 'OK' : 'FAIL'} ${checks.filter((c) => c.ok).length}/${checks.length}`);
await rm(tmp, { recursive: true, force: true });
process.exitCode = failures.length ? 1 : 0;
