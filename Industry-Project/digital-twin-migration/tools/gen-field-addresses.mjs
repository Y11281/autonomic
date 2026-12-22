#!/usr/bin/env node
// 生成回环现场地址表：把 PLC 标签与设备状态镜像排进一段连续的保持寄存器。
//
// 为什么是"生成"而不是"猜现场地址"：
//  · 生成的是 **本机仿真从站** 的地址布局（endpoint 127.0.0.1:1502），不是现场 PLC 的地址。
//    每一行都带 verified:false；只有 gateway 的读→写→读往返能置 verified，且回环端点
//    会被强制标成 verifiedBy:'loopback-sim'（gateway.ts:120）。所以这张表不会被误读成"已接现场"。
//  · 布局必须连续且静态：一个 FC3 块读就能取回全部 43 个标签 + 23 台设备的状态镜像，
//    这样每周期只发生一次往返，读回值才可以真的用来驱动三维（而不是只做展示对照）。
//
// 布局（单位：16 位寄存器）：
//   hr:0..7    控制字      ctl.start / ctl.stop / ctl.reset / ctl.guard / ctl.auto + 3 保留
//   hr:8..50   PLC 标签    来自 contracts/plc-tag-inventory.json（43 个，按出现顺序）
//   hr:51..63  保留
//   hr:64..    设备状态镜像 每台设备 4 字：speed(float32, 2 字) + lampMask(uint16) + busy(uint16)
//
// 用法：
//   node tools/gen-field-addresses.mjs [--out data/field-addresses.loopback.json]
//        [--binding-out contracts/protocol-binding.json] [--endpoint 127.0.0.1:1502]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const outFile = path.resolve(root, argOf('--out', 'data/field-addresses.loopback.json'));
const bindingOut = path.resolve(root, argOf('--binding-out', 'contracts/protocol-binding.json'));
const endpoint = String(argOf('--endpoint', '127.0.0.1:1502'));

const readJson = async (rel) => JSON.parse(await readFile(path.join(root, rel), 'utf8'));

const CONTROL = [
  { slug: 'ctl-start', tag: 'ctl.start', note: 'PLC 主程序启动位（UI 开始 → 寄存器 → 解码 → PLC 输入）' },
  { slug: 'ctl-stop', tag: 'ctl.stop', note: '停止位' },
  { slug: 'ctl-reset', tag: 'ctl.reset', note: '复位位' },
  { slug: 'ctl-guard', tag: 'ctl.guard', note: '安全门/护栏位' },
  { slug: 'ctl-auto', tag: 'ctl.auto', note: '自动模式位' },
];

function slugOf(tag) {
  return 'tag-' + String(tag).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
}

function directionOf(suggested) {
  const s = String(suggested ?? '');
  if (s.includes('write')) return 'write';
  if (s.includes('read')) return 'read';
  return 'rw';
}

const [inventory, contract, manifest] = await Promise.all([
  readJson('contracts/plc-tag-inventory.json'),
  readJson('contracts/device-drive-contract.json'),
  readJson('data/manifest.json'),
]);

const instances = [];
for (const device of contract.devices ?? []) {
  for (const inst of device.inScene?.instances ?? []) {
    instances.push({ id: String(inst.id), name: String(inst.name ?? inst.id), packageId: String(device.packageId ?? '') });
  }
}
instances.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
if (instances.length === 0) {
  console.error('生成失败：device-drive-contract.json 没有任何 inScene 实例');
  process.exit(2);
}

const bindings = [];
const layout = { control: [], tags: [], state: [] };

let addr = 0;
for (const ctl of CONTROL) {
  bindings.push({
    id: ctl.slug, tag: ctl.tag, protocol: 'modbus-tcp', endpoint,
    address: `hr:${addr}`, dataType: 'uint16', wordOrder: 'be',
    scale: 1, offset: 0, direction: ctl.tag === 'ctl-start' || ctl.tag === 'ctl-auto' || ctl.tag === 'ctl-guard' ? 'write' : 'write',
    pollMs: 50, verified: false,
    note: ctl.note,
  });
  layout.control.push({ tag: ctl.tag, address: `hr:${addr}`, words: 1, meaning: ctl.note });
  addr += 1;
}
while (layout.control.length < 8) {
  bindings.push({
    id: `ctl-reserved-${layout.control.length}`, tag: `ctl.reserved.${layout.control.length}`, protocol: 'modbus-tcp', endpoint,
    address: `hr:${addr}`, dataType: 'uint16', wordOrder: 'be', scale: 1, offset: 0,
    direction: 'rw', pollMs: 200, verified: false, note: '保留',
  });
  layout.control.push({ tag: `ctl.reserved.${layout.control.length}`, address: `hr:${addr}`, words: 1, meaning: '保留' });
  addr += 1;
}

// 43 个标签：方向沿用清单里的 suggestedDirection（那是"建议"，不是已验证的现场方向）。
for (const item of inventory.tags ?? []) {
  const tag = String(item.tag);
  const count = 1;
  bindings.push({
    id: slugOf(tag), tag, protocol: 'modbus-tcp', endpoint,
    address: `hr:${addr}`, dataType: 'uint16', wordOrder: 'be', scale: 1, offset: 0,
    direction: directionOf(item.suggestedDirection), pollMs: 50, verified: false,
    note: `${item.packageId ?? ''} · ${item.semantic ?? ''}`.trim(),
  });
  layout.tags.push({ tag, address: `hr:${addr}`, words: count, packageId: item.packageId ?? '', semantic: item.semantic ?? '' });
  addr += count;
}

// 补齐到 64，保证状态镜像块起始地址固定，便于两端对齐。
while (addr < 64) {
  bindings.push({
    id: `tag-pad-${addr}`, tag: `pad.${addr}`, protocol: 'modbus-tcp', endpoint,
    address: `hr:${addr}`, dataType: 'uint16', wordOrder: 'be', scale: 1, offset: 0,
    direction: 'rw', pollMs: 200, verified: false, note: '填充（保持状态块对齐）',
  });
  addr += 1;
}

for (const inst of instances) {
  const base = addr;
  bindings.push({
    id: `state-${inst.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-speed`,
    tag: `state.${inst.id}.speed`, protocol: 'modbus-tcp', endpoint,
    address: `hr:${base}`, dataType: 'float32', wordOrder: 'le', scale: 1, offset: 0,
    direction: 'rw', pollMs: 50, verified: false,
    note: `${inst.name} 输送面线速度（m/s 或 ω rad/s）· float32 低字在前`,
  });
  bindings.push({
    id: `state-${inst.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-lamp`,
    tag: `state.${inst.id}.lamp`, protocol: 'modbus-tcp', endpoint,
    address: `hr:${base + 2}`, dataType: 'uint16', wordOrder: 'be', scale: 1, offset: 0,
    direction: 'rw', pollMs: 50, verified: false,
    note: `${inst.name} 灯位掩码`,
  });
  bindings.push({
    id: `state-${inst.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-busy`,
    tag: `state.${inst.id}.busy`, protocol: 'modbus-tcp', endpoint,
    address: `hr:${base + 3}`, dataType: 'uint16', wordOrder: 'be', scale: 1, offset: 0,
    direction: 'rw', pollMs: 50, verified: false,
    note: `${inst.name} 忙位`,
  });
  layout.state.push({
    instanceId: inst.id, name: inst.name, speedAt: `hr:${base}`, lampAt: `hr:${base + 2}`, busyAt: `hr:${base + 3}`,
  });
  addr += 4;
}

const registerCount = addr;
const config = {
  schema: 'digital-twin/field-addresses@1',
  writeThrough: true,
  updatedAt: new Date().toISOString(),
  meta: {
    peer: 'loopback-sim',
    endpoint,
    registerCount,
    generatedBy: 'tools/gen-field-addresses.mjs',
    generatedFrom: ['contracts/plc-tag-inventory.json', 'contracts/device-drive-contract.json'],
    honesty: '本表是本机仿真从站的布局，不是现场 PLC 地址；verified 只能由读写往返置位，回环端点强制标 loopback-sim。',
    layout,
  },
  bindings,
};

await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, JSON.stringify(config, null, 2));

const bindingDoc = {
  schema: 'digital-twin/protocol-binding@1',
  generatedFrom: 'contracts/plc-tag-inventory.json + contracts/device-drive-contract.json',
  generatedAt: new Date().toISOString(),
  peer: 'loopback-sim',
  endpoint,
  registerCount,
  note: '这是回环仿真从站的绑定表，填的是本机地址而不是现场地址。现场交付前必须由协议分析员按真实 PLC 重填并保留往返证据。',
  bindingCount: bindings.length,
  bindings: bindings.map((b, i) => ({
    id: b.id, tag: b.tag, packageId: '', protocol: b.protocol, endpoint: b.endpoint,
    address: b.address, dataType: b.dataType, wordOrder: b.wordOrder,
    scale: b.scale, offset: b.offset, direction: b.direction, updateRateHz: b.pollMs ? 1000 / b.pollMs : 20,
    verified: false, verifiedBy: null, note: b.note ?? '',
  })),
};
await mkdir(path.dirname(bindingOut), { recursive: true });
await writeFile(bindingOut, JSON.stringify(bindingDoc, null, 2));

const counts = bindings.reduce((acc, b) => { acc[b.direction] = (acc[b.direction] ?? 0) + 1; return acc; }, {});
console.log(`[gen-field-addresses] ${bindings.length} 条绑定 · ${registerCount} 个寄存器 · 端点 ${endpoint}`);
console.log(`[gen-field-addresses] 方向分布 ${JSON.stringify(counts)} · 设备状态 ${layout.state.length} 台`);
console.log(`[gen-field-addresses] 写入 ${path.relative(root, outFile)} 与 ${path.relative(root, bindingOut)}`);
console.log('[gen-field-addresses] 提示：serve.mjs 启动时需要 field-sim.mjs 监听同一端点，否则绑定读不到值。');
