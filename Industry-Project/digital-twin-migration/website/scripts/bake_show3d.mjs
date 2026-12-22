#!/usr/bin/env node
// 烘焙展示站三维重放数据（website/scripts/show3d-data.json）。
//
// 数据来源全部是真实项目：
//   · 货物/关节/整机位姿：viewer 的忠实运行时 twin-runtime（60Hz 步进，15Hz 采样，t = 0..112s，覆盖初始满托出料→
//     排箱组层→机器人码垛→缠膜→转盘→上架叉车首趟回 home）；
//   · 关节 → link 局部位姿：viewer/src/sim/rig-fk.ts 的权威 FK（与 viewer 渲染同一套公式，锚点按展示站原型 GLB 节点）；
//   · 货物/托盘几何与贴图：runtime/engine 的 cargoBoxMesh / palletMesh 与 viewer/public/textures；
//   · manifest 缺失的展示站原型（dt.shape / dt.stairs / dt.platform）：直接内嵌对应 variant GLB。
//
// 用法：node website/scripts/bake_show3d.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const viewerDir = path.join(root, 'viewer');
const cacheDir = path.join(here, '.cache');
const outFile = path.join(here, 'show3d-data.json');

const r4 = (x) => Math.round(x * 1e4) / 1e4;
const b64u8 = (u8) => Buffer.from(u8.buffer, u8.byteOffset, u8.byteLength).toString('base64');
const b64i16 = (a) => b64u8(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const b64f32 = (a) => b64u8(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));

async function ensureHelpers() {
  const out = path.join(cacheDir, 'bake-helpers.mjs');
  if (fs.existsSync(out)) return import(pathToFileURL(out).href);
  fs.mkdirSync(cacheDir, { recursive: true });
  const entry = path.join(viewerDir, 'src/sim/_bake-entries.ts');
  fs.writeFileSync(entry,
    "export * from './rig-fk.ts';\n" +
    "export { cargoBoxMesh, CARGO_BOX_BEVEL } from '../../../runtime/engine/src/render/parts/cargoBoxMesh.ts';\n" +
    "export { palletMesh } from '../../../runtime/engine/src/render/parts/palletMesh.ts';\n");
  try {
    const req = createRequire(path.join(viewerDir, 'package.json'));
    const vite = await import(pathToFileURL(req.resolve('vite')).href);
    await vite.build({
      configFile: false, logLevel: 'warn', root: viewerDir,
      build: { lib: { entry, formats: ['es'], fileName: () => 'bake-helpers.mjs' }, outDir: cacheDir, emptyOutDir: false, minify: false },
    });
  } finally {
    fs.rmSync(entry, { force: true });
  }
  return import(pathToFileURL(out).href);
}

const helpers = await ensureHelpers();
const { createTwinRuntime } = await import(pathToFileURL(path.join(viewerDir, 'dist/runtime/twin-runtime.mjs')).href);

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'data/manifest.json'), 'utf8'));
const catalog = helpers.normalizeCatalog(JSON.parse(fs.readFileSync(path.join(root, 'source/catalog.json'), 'utf8')));
const contract = JSON.parse(fs.readFileSync(path.join(root, 'contracts/device-drive-contract.json'), 'utf8'));
const htmlPath = path.join(root, 'website/site/waretwin-showsite.html');
const html = fs.readFileSync(htmlPath, 'utf8');

// ── 展示站内嵌原型 GLB 的节点名（FK 锚点按它算） ──────────────────────────────
const b64block = html.match(/var GLB_B64=\{([\s\S]*?)\n\};/)?.[1] ?? '';
const B64 = {};
for (const m of b64block.matchAll(/([a-zA-Z0-9_]+):'([A-Za-z0-9+/=]+)'/g)) {
  if (!m[1].startsWith('x_')) B64[m[1]] = m[2];
}
function glbNodeNames(b64) {
  const buf = Buffer.from(b64, 'base64');
  const len = buf.readUInt32LE(12);
  const g = JSON.parse(buf.subarray(20, 20 + len).toString('utf8'));
  return new Set((g.nodes ?? []).map((n) => n.name).filter(Boolean));
}
const nodeSets = {};
for (const k of Object.keys(B64)) nodeSets[k] = glbNodeNames(B64[k]);

const keyOfPkg = {
  'dt.flex-conveyor': 'flex', 'dt.diverter': 'diverter', 'dt.blade-stop': 'blade', 'dt.chain-transfer': 'chain',
  'dt.six-axis-robot': 'robot', 'dt.safety-gate': 'gate', 'dt.pallet-dispenser': 'dispenser',
  'dt.stretch-wrapper': 'wrapper', 'dt.turntable-conveyor': 'turntable', 'dt.agv': 'agv',
};
const instById = new Map(manifest.instances.map((i) => [i.id, i]));
const modelByKey = new Map(manifest.models.map((m) => [m.key, m]));

// ── 12 台设备 → rig 绑定（同 viewer live.ts 的口径） ───────────────────────────
const devices = [];
for (const d of contract.devices ?? []) {
  const key = keyOfPkg[d.packageId];
  if (!key) continue;
  const pkg = catalog.find((p) => p.id === d.packageId);
  if (!pkg) throw new Error('catalog 缺包: ' + d.packageId);
  for (const ref of d.inScene?.instances ?? []) {
    const inst = instById.get(ref.id);
    const modelParams = inst?.modelKey ? modelByKey.get(String(inst.modelKey))?.params : undefined;
    const overrides = { ...(modelParams ?? {}), ...(ref.params ?? {}), ...(inst?.params ?? {}) };
    const rig = helpers.createPartRig(pkg, overrides);
    if (!rig) throw new Error('rig 构建失败: ' + ref.id);
    const hasNode = (n) => nodeSets[key].has(n);
    const targets = [];
    rig.links.forEach((link, i) => {
      if (!hasNode(link.name)) return;
      targets.push({ i, name: link.name, anchor: helpers.nearestAnchoredAncestor(rig, i, hasNode) });
    });
    devices.push({ id: ref.id, key, rig, targets });
  }
}
console.log('[bake] devices:', devices.map((d) => d.id + ':' + d.targets.length).join(' '));

const T_END = 112;
const EVERY = 4; // 15 Hz 采样（60 Hz / 4）
const AGV_IDS = ['pt_216', 'pt_217'];
const CARGO_PKGS = new Set(['dt.box', 'dt.pallet', 'dt.unit-load', 'dt.tote']);

// ── 第一遍：每件货物的首帧位置与最大位移 → 区分静态/动态 ─────────────────────
async function pass1() {
  const rt = await createTwinRuntime();
  const hz = rt.hz || 60;
  const n = Math.round((T_END * hz) / EVERY) + 1;
  const firstPos = new Map();
  const disp = new Map();
  const firstSample = new Map();
  const sample = (f, sIdx) => {
    for (let i = 0; i < f.count; i++) {
      const id = f.ids[i];
      const x = f.positions[i * 3], y = f.positions[i * 3 + 1], z = f.positions[i * 3 + 2];
      let fp = firstPos.get(id);
      if (!fp) { fp = [x, y, z]; firstPos.set(id, fp); firstSample.set(id, sIdx); disp.set(id, 0); }
      const d = Math.hypot(x - fp[0], y - fp[1], z - fp[2]);
      if (d > disp.get(id)) disp.set(id, d);
    }
  };
  sample(rt.frame(), 0);
  for (let s = 1; s < n; s++) { for (let k = 0; k < EVERY; k++) rt.step(); sample(rt.frame(), s); }
  const dynamic = new Set();
  for (const [id, d] of disp) if ((firstSample.get(id) ?? 0) > 0 || d > 0.01) dynamic.add(id);
  return { hz, n, dynamic };
}

const p1 = await pass1();
console.log('[bake] pass1 cargo ids:', p1.dynamic.size, 'dynamic;', 'n samples', p1.n);

// ── 第二遍：采样 link 局部位姿 / AGV 位姿 / 货物轨迹 / 裹膜事件 ────────────────
const N = p1.n;
const linkRaw = {};
for (const dev of devices) linkRaw[dev.id] = new Float64Array(dev.targets.length * 7 * N);
const base = { pt_216: { x: new Float32Array(N), z: new Float32Array(N), yaw: new Float32Array(N) }, pt_217: { x: new Float32Array(N), z: new Float32Array(N), yaw: new Float32Array(N) } };
for (const id of AGV_IDS) {
  const inst = instById.get(id);
  const homeX = inst.position[0], homeZ = inst.position[2], homeYaw = inst.rotation?.[1] ?? 0;
  for (let s = 0; s < N; s++) { base[id].x[s] = homeX; base[id].z[s] = homeZ; base[id].yaw[s] = homeYaw; }
}
const dynRec = new Map(); // id -> { from, data:[7*len], half, color, kind }
const staticRows = [];
const dressMap = new Map();

const rt = await createTwinRuntime();
const EMPTY = {};
function sampleAll(f, s) {
  // links
  for (const dev of devices) {
    const values = (f.joints && f.joints[dev.id]) || EMPTY;
    const flat = dev.rig.world(values, f.subPoses ? f.subPoses[dev.id] : undefined);
    const buf = linkRaw[dev.id];
    let o = s * dev.targets.length * 7;
    for (const t of dev.targets) {
      const l = helpers.localAgainst(flat, t.i, t.anchor);
      buf[o++] = l.px; buf[o++] = l.py; buf[o++] = l.pz;
      buf[o++] = l.qx; buf[o++] = l.qy; buf[o++] = l.qz; buf[o++] = l.qw;
    }
  }
  // AGV basePoses（缺该帧时沿用上一帧）
  const bp = f.basePoses ?? {};
  for (const id of AGV_IDS) {
    const b = bp[id];
    if (b) { base[id].x[s] = b.pos[0]; base[id].z[s] = b.pos[2]; base[id].yaw[s] = b.yaw; }
    else if (s > 0) { base[id].x[s] = base[id].x[s - 1]; base[id].z[s] = base[id].z[s - 1]; base[id].yaw[s] = base[id].yaw[s - 1]; }
  }
  // 货物
  for (let i = 0; i < f.count; i++) {
    const id = f.ids[i];
    const px = f.positions[i * 3], py = f.positions[i * 3 + 1], pz = f.positions[i * 3 + 2];
    const qx = f.quats[i * 4], qy = f.quats[i * 4 + 1], qz = f.quats[i * 4 + 2], qw = f.quats[i * 4 + 3];
    if (p1.dynamic.has(id)) {
      let rec = dynRec.get(id);
      if (!rec) {
        rec = { from: s, data: [], half: [r4(f.halfExtents[i * 3]), r4(f.halfExtents[i * 3 + 1]), r4(f.halfExtents[i * 3 + 2])], color: [r4(f.colors[i * 3]), r4(f.colors[i * 3 + 1]), r4(f.colors[i * 3 + 2])], kind: f.kinds[i] };
        dynRec.set(id, rec);
      }
      rec.data.push(px, py, pz, qx, qy, qz, qw);
    } else if (s === 0) {
      staticRows.push([id, f.kinds[i],
        r4(f.halfExtents[i * 3]), r4(f.halfExtents[i * 3 + 1]), r4(f.halfExtents[i * 3 + 2]),
        r4(f.colors[i * 3]), r4(f.colors[i * 3 + 1]), r4(f.colors[i * 3 + 2]),
        r4(px), r4(py), r4(pz), r4(qx), r4(qy), r4(qz), r4(qw)]);
    }
  }
  // 裹膜（dressings）：按 (anchor,id) 首次出现时刻记事件
  for (const d of f.dressings ?? []) {
    const key = d.anchor + ':' + d.id;
    if (!dressMap.has(key)) {
      dressMap.set(key, {
        from: s, anchor: d.anchor, id: d.id,
        min: [r4(d.min[0]), r4(d.min[1]), r4(d.min[2])],
        max: [r4(d.max[0]), r4(d.max[1]), r4(d.max[2])],
        color: [r4(d.color[0]), r4(d.color[1]), r4(d.color[2])], opacity: r4(d.opacity ?? 0.42),
      });
    }
  }
}

sampleAll(rt.frame(), 0);
for (let s = 1; s < N; s++) { for (let k = 0; k < EVERY; k++) rt.step(); sampleAll(rt.frame(), s); }
console.log('[bake] pass2 done. static', staticRows.length, 'dynamic', dynRec.size, 'dressings', dressMap.size);

// ── 输出：links ──────────────────────────────────────────────────────────────
const outLinks = {};
for (const dev of devices) {
  const nt = dev.targets.length;
  const buf = linkRaw[dev.id];
  const varying = [];
  const statics = {};
  for (let t = 0; t < nt; t++) {
    let moved = false;
    const o0 = t * 7;
    for (let s = 1; s < N && !moved; s++) {
      const o = s * nt * 7 + t * 7;
      for (let k = 0; k < 7; k++) if (Math.abs(buf[o + k] - buf[o0 + k]) > 1e-4) { moved = true; break; }
    }
    if (moved) varying.push(t);
    else statics[dev.targets[t].name] = Array.from(buf.slice(o0, o0 + 7), r4);
  }
  let maxAbs = 0;
  for (const t of varying) for (let s = 0; s < N; s++) {
    const o = s * nt * 7 + t * 7;
    for (let k = 0; k < 3; k++) if (Math.abs(buf[o + k]) > maxAbs) maxAbs = Math.abs(buf[o + k]);
  }
  const pscale = maxAbs <= 3.0 ? 10000 : Math.max(100, Math.floor(32767 / maxAbs));
  const out = new Int16Array(N * varying.length * 7);
  let w = 0;
  const prevQ = varying.map(() => null);
  for (let s = 0; s < N; s++) {
    for (let vi = 0; vi < varying.length; vi++) {
      const t = varying[vi];
      const o = s * nt * 7 + t * 7;
      out[w++] = Math.max(-32768, Math.min(32767, Math.round(buf[o] * pscale)));
      out[w++] = Math.max(-32768, Math.min(32767, Math.round(buf[o + 1] * pscale)));
      out[w++] = Math.max(-32768, Math.min(32767, Math.round(buf[o + 2] * pscale)));
      let q = [buf[o + 3], buf[o + 4], buf[o + 5], buf[o + 6]];
      const pq = prevQ[vi];
      if (pq && q[0] * pq[0] + q[1] * pq[1] + q[2] * pq[2] + q[3] * pq[3] < 0) q = [-q[0], -q[1], -q[2], -q[3]];
      prevQ[vi] = q;
      out[w++] = Math.round(q[0] * 32767); out[w++] = Math.round(q[1] * 32767);
      out[w++] = Math.round(q[2] * 32767); out[w++] = Math.round(q[3] * 32767);
    }
  }
  outLinks[dev.id] = { names: varying.map((t) => dev.targets[t].name), pscale, data: b64i16(out), statics };
}

// ── 输出：base（AGV 整机位姿，yaw 先解缠绕） ─────────────────────────────────
const outBase = { n: N, dt: EVERY / p1.hz };
for (const id of AGV_IDS) {
  const xs = Array.from(base[id].x, r4), zs = Array.from(base[id].z, r4);
  const yaw = Array.from(base[id].yaw, (v) => v);
  for (let s = 1; s < N; s++) {
    let d = yaw[s] - yaw[s - 1];
    if (d > Math.PI) { for (let k = s; k < N; k++) yaw[k] -= 2 * Math.PI; d -= 2 * Math.PI; }
    else if (d < -Math.PI) { for (let k = s; k < N; k++) yaw[k] += 2 * Math.PI; d += 2 * Math.PI; }
  }
  outBase[id] = { x: xs, z: zs, yaw: Array.from(yaw, r4) };
}

// ── 输出：cargo 动态轨迹 ─────────────────────────────────────────────────────
const outDyn = [];
for (const [id, rec] of dynRec) {
  const len = rec.data.length / 7;
  const last = rec.data.slice((len - 1) * 7, len * 7);
  let cut = len - 1;
  for (let k = len - 2; k >= 0; k--) {
    const o = k * 7;
    const dp = Math.abs(rec.data[o] - last[0]) + Math.abs(rec.data[o + 1] - last[1]) + Math.abs(rec.data[o + 2] - last[2]);
    const dq = Math.abs(rec.data[o + 3] - last[3]) + Math.abs(rec.data[o + 4] - last[4]) + Math.abs(rec.data[o + 5] - last[5]) + Math.abs(rec.data[o + 6] - last[6]);
    if (dp > 0.002 || dq > 0.004) { cut = Math.min(len - 1, k + 1); break; }
    cut = k;
  }
  const toIdx = Math.max(0, cut);
  const b = [rec.data[0], rec.data[1], rec.data[2]];
  let maxd = 0;
  for (let k = 0; k <= toIdx; k++) {
    const o = k * 7;
    for (let a = 0; a < 3; a++) { const d = Math.abs(rec.data[o + a] - b[a]); if (d > maxd) maxd = d; }
  }
  const ps = maxd <= 30 ? 1000 : Math.max(20, Math.floor(32767 / maxd));
  const out = new Int16Array((toIdx + 1) * 7);
  let w = 0;
  for (let k = 0; k <= toIdx; k++) {
    const o = k * 7;
    out[w++] = Math.max(-32768, Math.min(32767, Math.round((rec.data[o] - b[0]) * ps)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round((rec.data[o + 1] - b[1]) * ps)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round((rec.data[o + 2] - b[2]) * ps)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round(rec.data[o + 3] * 32767)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round(rec.data[o + 4] * 32767)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round(rec.data[o + 5] * 32767)));
    out[w++] = Math.max(-32768, Math.min(32767, Math.round(rec.data[o + 6] * 32767)));
  }
  outDyn.push({ id, from: rec.from, to: rec.from + toIdx, base: b.map(r4), ps, half: rec.half, color: rec.color, kind: rec.kind, data: b64i16(out) });
}

// ── 输出：manifest 中展示站没有原型的实例（shape / platform / stairs）─────────
const place = JSON.parse(html.match(/var PLACE=(\[[\s\S]*?\]);\s*\n/)[1]);
const placeHas = (key, pos) => place.some((r) => r[0] === key && Math.abs(r[1] - pos[0]) < 0.05 && Math.abs(r[3] - pos[2]) < 0.05);
const siteKeyOfPkg = {
  'dt.floor-marking': 'marking', 'dt.diffuse-sensor': 'sensor', 'dt.fence': 'fence', 'dt.push-button': 'button',
  'dt.roller-conveyor': 'roller', 'dt.light-curtain': 'curtain', 'dt.rack': 'rack', 'dt.bollards': 'bollards',
  'dt.box-spawner': 'spawner', 'dt.barcode-scanner': 'scanner', 'dt.stack-light': 'stacklight', 'dt.guard-rail': 'rail',
  'dt.stretch-wrapper': 'wrapper', 'dt.diverter': 'diverter', 'dt.blade-stop': 'blade', 'dt.safety-gate': 'gate',
  'dt.pallet-dispenser': 'dispenser', 'dt.turntable-conveyor': 'turntable', 'dt.flex-conveyor': 'flex',
  'dt.six-axis-robot': 'robot', 'dt.agv': 'agv', 'dt.chain-transfer': 'chain',
};
const extras = new Map();
const extraPlace = [];

for (const s of manifest.instances) {
  if (!s.packageId || CARGO_PKGS.has(s.packageId)) continue;
  const key = siteKeyOfPkg[s.packageId] ?? null;
  if (key && placeHas(key, s.position)) continue;
  const modelKey = s.modelKey;
  const model = modelByKey.get(modelKey);
  if (!model || !model.file) continue;
  const ekey = 'x_' + modelKey.slice(0, 8);
  if (!extras.has(ekey)) extras.set(ekey, Buffer.from(fs.readFileSync(path.join(root, model.file))).toString('base64'));
  extraPlace.push([ekey, r4(s.position[0]), r4(s.position[1]), r4(s.position[2]), r4(s.rotation?.[1] ?? 0), 1, 1, 1, 1]);
}
console.log('[bake] extras models', extras.size, 'extra place rows', extraPlace.length);

// ── 输出：货物/托盘几何 + 贴图（与 viewer cargo 同一套几何与材质贴图）──────────
const boxMesh = helpers.cargoBoxMesh();
const palMesh = helpers.palletMesh();
const geo = {
  box: {
    p: b64f32(boxMesh.positions.map((v) => v * 0.5)),
    n: b64f32(boxMesh.normals.slice()),
    u: b64f32(boxMesh.uvs.slice()),
    idx: b64u8(new Uint8Array(boxMesh.indices.buffer, boxMesh.indices.byteOffset, boxMesh.indices.byteLength)),
    nidx: boxMesh.indices.length,
  },
  pallet: {
    p: b64f32(palMesh.positions.slice()),
    n: b64f32(palMesh.normals.slice()),
    u: b64f32(palMesh.uvs.slice()),
    idx: b64u8(new Uint8Array(palMesh.indices.buffer, palMesh.indices.byteOffset, palMesh.indices.byteLength)),
    nidx: palMesh.indices.length,
  },
};
const texFile = (name) => 'data:image/webp;base64,' + fs.readFileSync(path.join(viewerDir, 'public/textures', name)).toString('base64');
const tex = {
  boxMap: texFile('BoxCardboard.webp'), boxNormal: texFile('BoxCardboardNormal.webp'), boxRough: texFile('BoxCardboardRoughness.webp'),
  palMap: texFile('PalletWood.webp'), palNormal: texFile('PalletWoodNormal.webp'), palRough: texFile('PalletWoodRoughness.webp'),
};

const devPos = {};
for (const dev of devices) { const inst = instById.get(dev.id); devPos[dev.id] = [r4(inst.position[0]), r4(inst.position[1]), r4(inst.position[2])]; }

const data = {
  meta: { tEnd: T_END, fps: p1.hz / EVERY, n: N, hz: p1.hz, source: 'viewer/dist/runtime/twin-runtime + rig-fk' },
  devPos,
  links: outLinks,
  base: outBase,
  cargoStatic: staticRows,
  cargoDynamic: outDyn,
  dressings: Array.from(dressMap.values()),
  extras: Array.from(extras, ([key, b64]) => ({ key, b64 })),
  extraPlace,
  geo,
  tex,
};
const json = JSON.stringify(data);
fs.writeFileSync(outFile, json);
console.log('[bake] wrote', path.relative(process.cwd(), outFile), (json.length / 1048576).toFixed(2) + ' MB');
