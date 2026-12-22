#!/usr/bin/env node
// 三维建模 ↔ 设备数据 的绑定断言。
//
// 为什么要有这一步：GLB 里的节点名（pt_<n>、link 名）与遥测里的实例/关节名一旦对不上，
// 场景会"加载成功但一动不动"，而前端不会报错——这正是过去 A6 回归项缺失留下的坑。
// 这份脚本把"名字对得上"从约定变成可执行断言。
//
// 用法：node tools/verify-model-bindings.mjs [--evidence evidence/model-bindings.json]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const evidenceFile = path.resolve(root, argOf('--evidence', 'evidence/model-bindings.json'));

/** 只读 GLB 的 JSON 块，不加载几何：解析头 + chunk0，够拿节点名与 extras。 */
function readGlbJson(file) {
  const buf = readFileSync(file);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error('不是 GLB: ' + file);
  const chunkLength = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== 0x4e4f534a) throw new Error('chunk0 不是 JSON: ' + file);
  return JSON.parse(buf.subarray(20, 20 + chunkLength).toString('utf8'));
}

// 同步读，避免大文件异步竞态；只在验收脚本里用。
import { readFileSync } from 'node:fs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const contract = JSON.parse(await readFile(path.join(root, 'contracts', 'device-drive-contract.json'), 'utf8'));
const manifest = JSON.parse(await readFile(path.join(root, 'data', 'manifest.json'), 'utf8'));

const devices = contract.devices ?? [];
check('设备契约非空', devices.length > 0, `${devices.length} 台设备`);

let missingFiles = 0;
let jointTotal = 0;
let jointBound = 0;
const unresolved = [];

for (const device of devices) {
  const file = path.join(root, device.file ?? '');
  if (!device.file || !existsSync(file)) {
    missingFiles += 1;
    unresolved.push({ device: device.key, reason: '模型文件不存在', file: device.file });
    continue;
  }
  let doc;
  try { doc = readGlbJson(file); } catch (error) {
    unresolved.push({ device: device.key, reason: 'GLB 解析失败：' + error.message, file: device.file });
    continue;
  }
  const names = new Set();
  const links = new Set();
  for (const node of doc.nodes ?? []) {
    if (node.name) names.add(node.name);
    const linkName = node.extras?.linkName ?? node.userData?.linkName;
    if (linkName) links.add(linkName);
  }
  for (const joint of device.joints ?? []) {
    // cosmetic 关节（如轮子、活塞）也算：它们由同一套 FK 驱动，缺节点同样是静默失效。
    jointTotal += 1;
    if (names.has(joint.link) || links.has(joint.link)) jointBound += 1;
    else unresolved.push({ device: device.key, packageId: device.packageId, joint: joint.name, link: joint.link, reason: 'GLB 里没有该 link 节点' });
  }
}

check('模型文件齐全', missingFiles === 0, `${devices.length - missingFiles}/${devices.length}`);
check('关节 link 全部命中', jointBound === jointTotal, `${jointBound}/${jointTotal}`);

// 实例级：factory.glb 必须包含每个 inScene 实例的 pt_<id> 节点，否则 3D 与遥测按 id 对不上。
const factoryFile = path.join(root, 'models', 'factory.glb');
const instances = devices.flatMap((d) => (d.inScene?.instances ?? []).map((i) => i.id));
let factoryNames = new Set();
if (existsSync(factoryFile)) {
  const doc = readGlbJson(factoryFile);
  for (const node of doc.nodes ?? []) if (node.name) factoryNames.add(node.name);
  const missing = instances.filter((id) => !factoryNames.has(id));
  check('工厂 GLB 覆盖全部契约实例', missing.length === 0, `缺失 ${missing.length}/${instances.length}${missing.length ? '：' + missing.slice(0, 8).join(',') : ''}`);
  const manifestInstances = (manifest.instances ?? []).length;
  const coveredManifest = (manifest.instances ?? []).filter((i) => factoryNames.has(i.id)).length;
  check('工厂 GLB 覆盖 manifest 实例', coveredManifest === manifestInstances, `${coveredManifest}/${manifestInstances}`);
} else {
  check('工厂 GLB 存在', false, factoryFile);
}

const pass = results.filter((r) => r.ok).length;
const evidence = {
  schema: 'digital-twin/model-bindings@1',
  verifiedAt: new Date().toISOString(),
  ok: pass === results.length,
  pass,
  total: results.length,
  devices: devices.length,
  jointTotal,
  jointBound,
  instanceCount: instances.length,
  unresolved: unresolved.slice(0, 200),
  results,
};
await mkdir(path.dirname(evidenceFile), { recursive: true });
await writeFile(evidenceFile, JSON.stringify(evidence, null, 2));
console.log(`\n${pass}/${results.length} 通过 · 证据 ${path.relative(root, evidenceFile)}`);
process.exit(evidence.ok ? 0 : 1);
