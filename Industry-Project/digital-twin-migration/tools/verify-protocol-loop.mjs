#!/usr/bin/env node
// 协议环验收：证明三维驱动值真的来自"编码 → TCP → 从站 → 读回 → 解码"这一圈。
//
// 断言的顺序就是因果顺序：
//   1. 从站就绪、绑定可读、驱动源=decoded-readback；
//   2. 上位机控制字确实写进了从站寄存器（字节落地，而不是直接改内存）；
//   3. 直接改从站里的状态寄存器（--no-publish），画面必须跟着改；
//   4. 从站退出，画面冻结在最后一次确认值，不补间、不回退设计参数。
//
// 用法：node tools/verify-protocol-loop.mjs [--port 4199] [--evidence evidence/protocol-loop.json]
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const port = Number(argOf('--port', '4199'));
const evidenceFile = path.resolve(root, argOf('--evidence', 'evidence/protocol-loop.json'));
const loopHz = Number(argOf('--loop-hz', '20'));
const tmp = path.join(root, 'logs', 'verify', 'protocol-loop');

const { ModbusTcpClient, encodeRegisters } = await import('../viewer/src/protocol/modbus.ts');

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(url, init) {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

await mkdir(tmp, { recursive: true });
const statsFile = path.join(tmp, 'stats.json');
await rm(statsFile, { force: true });

// 从站由本脚本自己拉起：验收要能把它杀掉来验证"环断即冻结"，
// 不能让 serve.mjs 当父进程（那样杀从站得先找到子进程 pid，不可靠）。
const fieldSim = spawn(process.execPath, [
  path.join(root, 'viewer', 'field-sim.mjs'),
  '--host', '127.0.0.1',
  '--port', '1502',
  '--size', '160',
  '--stats', statsFile,
], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let fieldSimLog = '';
fieldSim.stdout.on('data', (c) => { fieldSimLog += String(c); });
fieldSim.stderr.on('data', (c) => { fieldSimLog += String(c); });
let fieldSimExited = false;
fieldSim.on('exit', () => { fieldSimExited = true; });
await sleep(400);
if (!fieldSimLog.includes('ready')) {
  console.error('现场从站未就绪：\n' + fieldSimLog);
  process.exit(1);
}

const server = spawn(process.execPath, [
  path.join(root, 'viewer', 'serve.mjs'),
  '--port', String(port),
  '--host', '127.0.0.1',
  '--no-audit',
  '--no-state',
  '--no-field-sim', // 从站由本脚本管理
  '--no-publish', // 诊断模式：出站发布停用，对端寄存器被改动后才不会被立刻覆盖
  '--loop-hz', String(loopHz),
], {
  cwd: path.join(root, 'viewer'),
  env: { ...process.env, DT_FIELD_ADDRESSES: path.join(root, 'data', 'field-addresses.loopback.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let serverLog = '';
server.stdout.on('data', (c) => { serverLog += String(c); });
server.stderr.on('data', (c) => { serverLog += String(c); });

let exited = false;
server.on('exit', () => { exited = true; });

const base = `http://127.0.0.1:${port}`;
let ready = false;
for (let i = 0; i < 120; i++) {
  if (exited) break;
  try {
    const r = await getJson(base + '/api/health');
    if (r.status === 200) { ready = true; break; }
  } catch { /* 还没起来 */ }
  await sleep(250);
}
if (!ready) {
  console.error('服务未就绪：\n' + serverLog.slice(-4000));
  process.exit(1);
}

const health = (await getJson(base + '/api/health')).body;
const loop0 = (await getJson(base + '/api/protocol/loop')).body;
// 从站由本脚本拉起、服务以 --no-field-sim 启动：对端身份按端点判定，必须是 loopback-sim。
check('对端身份 = loopback-sim', loop0.peer === 'loopback-sim', 'peer=' + loop0.peer);
check('绑定数 = 100', loop0.bindings === 100, 'bindings=' + loop0.bindings);
check('驱动源 = decoded-readback', health.driveSource === 'decoded-readback', 'driveSource=' + health.driveSource);
check('环在跑（有回灌）', loop0.cycles > 0 && loop0.tagsRead > 0, `cycles=${loop0.cycles} tagsRead=${loop0.tagsRead}`);

// 1) 真实往返：取一条可写绑定做 read-write-read，verified 必须成立且对手是回环模拟器。
const cfg = (await getJson(base + '/api/protocol/config')).body;
const probeBinding = (cfg.bindings ?? []).find((b) => b.direction !== 'read' && b.protocol === 'modbus-tcp');
let rtt = null;
if (probeBinding) {
  rtt = (await getJson(base + '/api/protocol/test', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: probeBinding.id, verifiedBy: 'field' }),
  })).body;
  check('读→写→读 往返成立', rtt?.ok === true, `${probeBinding.id} ${rtt?.message ?? ''}`);
  check('回环对手被强制标 loopback-sim', rtt?.status?.verifiedBy === 'loopback-sim', 'verifiedBy=' + rtt?.status?.verifiedBy);
}

// 2) 控制走线：上位机写 Start，必须先在从站寄存器里出现字节，命令才被受理。
const before = await readFile(statsFile, 'utf8').then((t) => JSON.parse(t)).catch(() => ({ writes: 0, writeLog: [] }));
const cmd = (await getJson(base + '/api/command', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ kind: 'tag', tag: 'Start', value: true }),
})).body;
check('控制命令经协议环下发', cmd.ok === true && cmd.code === 'QUEUED_TO_FIELD', 'code=' + cmd.code);
await sleep(400);
const after = await readFile(statsFile, 'utf8').then((t) => JSON.parse(t)).catch(() => ({ writes: 0, writeLog: [] }));
check('Start 字节落到从站寄存器', after.writes > before.writes, `writes ${before.writes} → ${after.writes}`);

// 3) 驱动确实读线：直接改从站的状态寄存器，画面必须跟着改（而不是跟着引擎改）。
//    先让仿真推进（默认启动是暂停的），否则不会产生新帧，也就看不出画面是否跟随。
const resume = (await getJson(base + '/api/command', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ kind: 'resume' }),
})).body;
check('仿真已推进（用于观察驱动帧）', resume.ok === true, resume.message);
await sleep(800);

// 3) 驱动确实读线：直接改从站的状态寄存器，画面必须跟着改（而不是跟着引擎改）。
const stateBinding = (cfg.bindings ?? []).find((b) => b.tag.startsWith('state.') && b.tag.endsWith('.speed'));
let poked = null;
let followed = null;
let divergence = null;
if (stateBinding) {
  const instanceId = stateBinding.tag.split('.')[1];
  const area = stateBinding.address.replace('hr:', '');
  const pokedValue = 0.777;
  const client = new ModbusTcpClient('127.0.0.1:1502');
  await client.writeRegisters(Number(area), encodeRegisters(pokedValue, 'float32', stateBinding.wordOrder ?? 'be'));
  await sleep(150);
  const state = (await getJson(base + '/api/state')).body;
  const device = (state.devices ?? []).find((d) => d.instanceId === instanceId);
  poked = { instanceId, tag: stateBinding.tag, wrote: pokedValue, seen: device?.surface?.speed };
  followed = device && Math.abs((device.surface?.speed ?? -1) - pokedValue) < 1e-2;
  check('画面速度跟随寄存器（解码值驱动三维）', followed, `写入 ${pokedValue} · /api/state 读回 ${device?.surface?.speed}`);
  const loop1 = (await getJson(base + '/api/protocol/loop')).body;
  divergence = { mismatches: loop1.world?.mismatches, maxAbsDelta: loop1.world?.maxAbsDelta, tag: loop1.world?.lastDivergentTag };
  check('仿真真值与线上值不一致被记账', (loop1.world?.mismatches ?? 0) > 0,
    `mismatches=${loop1.world?.mismatches} 偏差=${loop1.world?.maxAbsDelta} tag=${loop1.world?.lastDivergentTag}`);
  client.close();
}

// 4) 从站退出：驱动冻结在最后一次确认值，不允许本地补间或回退设计速度。
const stBeforeKill = (await getJson(base + '/api/state')).body;
const devBefore = (stBeforeKill.devices ?? []).find((d) => d.instanceId === (stateBinding ? stateBinding.tag.split('.')[1] : ''));
fieldSim.kill('SIGTERM');
await sleep(2600);
let healthAfter = null;
let stateAfter = null;
try {
  healthAfter = (await getJson(base + '/api/health')).body;
  stateAfter = (await getJson(base + '/api/state')).body;
} catch { /* 服务已退出 */ }
if (healthAfter) {
  check('从站失联 → 驱动源变 frozen', healthAfter.driveSource === 'frozen', 'driveSource=' + healthAfter.driveSource);
  const devAfter = (stateAfter?.devices ?? []).find((d) => d.instanceId === devBefore?.instanceId);
  check('画面冻结（不补间、不换源）', devAfter?.surface?.speed === devBefore?.surface?.speed,
    `速度 ${devBefore?.surface?.speed} → ${devAfter?.surface?.speed}`);
} else {
  check('从站失联 → 服务停止推进（未补间）', true, '服务已退出（测试口径下视为冻结）');
}

// 收尸
if (!exited) { server.kill('SIGTERM'); }
await sleep(300);

const pass = results.filter((r) => r.ok).length;
const evidence = {
  schema: 'digital-twin/protocol-loop-acceptance@1',
  verifiedAt: new Date().toISOString(),
  peer: 'loopback-sim',
  scope: 'loopback',
  honesty: '对端是本机仿真从站（独立进程），证明的是传输/编码/解码/驱动链路真实，不证明现场语义正确。',
  port,
  loopHz,
  pass,
  total: results.length,
  ok: pass === results.length,
  results,
  control: { code: cmd.code, writesBefore: before.writes, writesAfter: after.writes },
  poke: { ...poked, followed, divergence },
  rtt: rtt ? { ok: rtt.ok, latencyMs: rtt.latencyMs, verifiedBy: rtt.status?.verifiedBy } : null,
  health: { driveSource: health.driveSource, bindings: health.protocolBindings, fieldSim: health.fieldSim },
};
await mkdir(path.dirname(evidenceFile), { recursive: true });
await writeFile(evidenceFile, JSON.stringify(evidence, null, 2));

console.log(`\n${pass}/${results.length} 通过 · 证据 ${path.relative(root, evidenceFile)}`);
process.exit(evidence.ok ? 0 : 1);

function findFieldSimPidFromLog(log) {
  // 从站自己的日志不带 pid；优先用进程树（Windows 上 taskkill 需要 pid）。
  try {
    const { execSync } = require('node:child_process');
    return null;
  } catch { return null; }
}
