// parity-rig-appliers.mjs —— 硬验收：同一 /api/frame 输入序列 → twin 部件状态时间序列 vs 引擎 语义期望。
// 用法: node tools/parity-rig-appliers.mjs [--frames N] [--interval MS] [--skip-record]
// 流程:
//  1) reset 仿真 → 录制 N 帧 slim 序列（values/lamps/beamHits/basePoses/conveyorSpeeds/displays/copySpeeds + tick）
//     → evidence/rig-frame-sequence.json
//  2) Node 侧独立按 引擎 公式计算期望序列（常量逐字抄自只读原件，来源见 viewer/src/rig-appliers.ts 头注；
//     期望值绝不取自 twin —— twin 只提供初始状态与目标结构这两类静态事实）
//  3) 生成 tools/actions/parity-rig.js：浏览器 pause 仿真 + rig.setEnabled(false)（SSE 自动路由停）
//     + rig.step(raw, dt=tickDiff/60) 逐帧 + probe() delta 编码回传
//  4) 经 tools/capture_viewer_cdp.mjs（唯一许可取证路径）执行 action → 解析 ACTION_RESULT
//  5) Node 折叠 delta → 实际序列；与期望逐字段比对 → checks / failures / maxAbsDelta
//  6) BEFORE failures：由 evidence/before-*.json 双采样对推导（语义需求 vs 实测零响应）
//  7) 写 evidence/parity-rig-appliers.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const N = arg('--frames', 360);
const INTERVAL = arg('--interval', 200);
const SKIP_RECORD = process.argv.includes('--skip-record');
const TOL = 2e-5; // probe  rounding 1e5 → 容差 2e-5
const TAU = Math.PI * 2;
const SPIN_SIGN = -1;
const SQUASH_TAU = 0.05;
const CHAIN_TILES = 16;
const ROLLER_R = 0.024;
const TURNTABLE_R = 0.04;

// ---- 常量独立移植（权威：source/Industry-Project 只读；与 rig-appliers.ts 同源不同实现）----
const s2l = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const srgbHex = (h) => [s2l(((h >> 16) & 255) / 255), s2l(((h >> 8) & 255) / 255), s2l((h & 255) / 255)];
const srgbCode = (code) => { const h = code.replace('#', ''); const f = (i) => +s2l(parseInt(h.slice(i, i + 2), 16) / 255).toFixed(4); return [f(0), f(2), f(4)]; };
const LAMP_OFF = srgbHex(0x2a2d31);
const LAMP_DEFS = {
  'dt.diffuse-sensor': { led: { on: [1, 0.35, 0], off: LAMP_OFF } },
  'dt.agv': { beacon: { on: [1, 0.55, 0], off: [0.25, 0.12, 0.02] } },
  'dt.stretch-wrapper': { beacon: { on: [1, 0.42, 0], off: [0.08, 0.035, 0.002] } },
  'dt.six-axis-robot': { vacuumLamp: { on: [0.15, 0.85, 0.2], off: [0.03, 0.06, 0.03] } },
  'dt.diverter': { red: { on: [0.74902, 0.05098, 0.05098], off: [0.29182, 0.11443, 0.11192] }, green: { on: [0, 1, 0.28235], off: [0.15295, 0.31398, 0.14995] } },
  'dt.barcode-scanner': { scan: { on: [1, 0.05, 0.03], off: [0.18, 0.18, 0.18] }, read: { on: [0.1, 1, 0.2], off: [0.18, 0.18, 0.18] } },
  'dt.light-curtain': { ossd: { on: [0.1, 1, 0.2], off: [0.18, 0.18, 0.18] }, stop: { on: [1, 0.06, 0.03], off: [0.18, 0.18, 0.18] }, muting: { on: [1, 0.45, 0.02], off: [0.18, 0.18, 0.18] } },
};
const STACK_SLOTS = ['seg1', 'seg2', 'seg3', 'seg4', 'seg5', 'seg6', 'seg7', 'seg8'].map((name, i) => {
  const pal = [srgbHex(0x2a9d3a), srgbHex(0xf2bd0f), srgbHex(0xd62828), srgbHex(0x2864d6), srgbHex(0xe8e8e8)][i % 5];
  const dark = srgbHex(0x222428);
  const off = pal.map((c, k) => +(dark[k] + (c - dark[k]) * 0.14).toFixed(4));
  return { name, on: pal, off, opacity: +(235 / 255).toFixed(4) };
});
const DISPENSER_SLOTS = [
  { name: 'ready', on: [0.0137, 0.4508, 0.0423], off: [0.0048, 0.0423, 0.0086] },
  { name: 'low', on: [0.8879, 0.3613, 0.0048], off: [0.0685, 0.0319, 0.0024] },
];
const BEAM_DIFFUSE = [1, 0.35, 0].map((c) => c * 0.4);
const BEAM_CURTAIN = [1, 0.06, 0.03].map((c) => c * 0.3);
const BEAM_EYE = [0.888, 0.473, 0.002].map((c) => c * 0.5);
const ESTOP_CAP = { on: [1, 0.15, 0.12], off: [0.448, 0.0072, 0.0049] }; // push-button/part.js L41 RED_LIT / L84 cap 材质色

const man = JSON.parse(readFileSync('data/manifest.json', 'utf8'));
const paramsOf = new Map(man.instances.map((i) => [i.id, i.params ?? {}]));
const pkgOf = new Map(man.instances.map((i) => [i.id, i.packageId ?? '']));
const r5 = (x) => Math.round(x * 1e5) / 1e5;

function lampDef(pid, name) {
  const pkg = pkgOf.get(pid);
  const params = paramsOf.get(pid) ?? {};
  if (pkg === 'dt.push-button') {
    if (params.emergencyStop === true) return ESTOP_CAP;
    const c = srgbCode(typeof params.buttonColor === 'string' ? params.buttonColor : '#b3140f');
    return { on: c, off: c };
  }
  return LAMP_DEFS[pkg]?.[name] ?? null;
}
function bankSlotDef(pid, name) {
  const pkg = pkgOf.get(pid);
  if (pkg === 'dt.stack-light') return STACK_SLOTS.find((s) => s.name === name) ?? null;
  if (pkg === 'dt.pallet-dispenser') return DISPENSER_SLOTS.find((s) => s.name === name) ?? null;
  return null;
}
function beamColor(pid, name) {
  const pkg = pkgOf.get(pid);
  if (pkg === 'dt.flex-conveyor') return BEAM_EYE;
  if (pkg === 'dt.diffuse-sensor') return BEAM_DIFFUSE;
  if (pkg === 'dt.light-curtain') return BEAM_CURTAIN;
  return null;
}
const speedOf = (frame, pid, key) => {
  const live = frame.values?.[pid]?.[key];
  if (typeof live === 'number') return live;
  const p = paramsOf.get(pid)?.[key];
  return typeof p === 'number' ? p : 0;
};
const anyHit = (lanes) => !!lanes && Object.values(lanes).some((b) => b && b.hit === true);

// ---- 期望引擎：从初始 probe 结构 + 帧序列独立演化 ----
function buildExpected(initial, frames) {
  const st = {};
  for (const [pid, p] of Object.entries(initial)) {
    st[pid] = {
      lamps: p.lamps.map((l) => ({ name: l.name, lit: l.on, def: lampDef(pid, l.name), opacity: l.opacity })),
      banks: p.banks.map((b) => ({ slots: b.slots.map((s) => ({ name: s.name, lit: s.on, def: bankSlotDef(pid, s.name) })) })),
      spins: p.spins.map((s) => ({ key: s.key, radius: s.radius, repeat: s.repeat, angle: s.angle, offset: s.offset })),
      scrolls: p.scrolls.map((s) => ({ key: s.key, tiles: s.tiles, offset: s.offset })),
      beams: p.beams.map((b) => ({ name: b.name, lane: pkgOf.get(pid) === 'dt.flex-conveyor' ? b.name : null, color: beamColor(pid, b.name), emissive: b.emissive.slice() })),
      squashes: p.squashes.map((s) => ({ signal: s.signal, cur: s.cur, scaleY: s.scaleY, posY: s.posY, anchorY: s.anchorY, baseY: s.baseY, baseScaleY: s.baseScaleY, frac: s.frac })),
      basePose: p.basePose ? { pos: p.basePose.pos.slice(), yaw: p.basePose.yaw } : null,
    };
  }
  const out = [snapshot(st)];
  for (let k = 1; k < frames.length; k++) {
    const f = frames[k];
    const dt = (f.tick - frames[k - 1].tick) / 60;
    if (dt > 0) {
      for (const [pid, s] of Object.entries(st)) {
        const lampState = f.lamps?.[pid] ?? {};
        for (const l of s.lamps) { const on = lampState[l.name] === true; if (l.lit !== on) l.lit = on; }
        for (const b of s.banks) for (const sl of b.slots) { const on = lampState[sl.name] === true; if (sl.lit !== on) sl.lit = on; }
        for (const sp of s.spins) {
          const v = speedOf(f, pid, sp.key);
          if (v !== 0 && sp.radius > 0) { sp.angle = sp.angle + (v / sp.radius) * dt; sp.offset = (((-SPIN_SIGN * sp.angle) / TAU) * sp.repeat) % 1; }
        }
        for (const sc of s.scrolls) {
          const v = speedOf(f, pid, sc.key);
          if (v !== 0) sc.offset = (sc.offset - v * sc.tiles * dt) % 1;
        }
        const lanes = f.beamHits?.[pid];
        for (const b of s.beams) {
          const hit = b.lane ? lanes?.[b.lane]?.hit === true : anyHit(lanes);
          b.emissive = hit ? b.color.slice() : [0, 0, 0];
        }
        for (const sq of s.squashes) {
          const target = lampState[sq.signal] === true ? 1 : 0;
          if (sq.cur !== target) {
            const kk = 1 - Math.exp(-dt / SQUASH_TAU);
            sq.cur += (target - sq.cur) * kk;
            if (Math.abs(target - sq.cur) < 1e-3) sq.cur = target;
            sq.scaleY = sq.baseScaleY * (1 - sq.frac * sq.cur);
            sq.posY = sq.baseY + sq.anchorY * sq.frac * sq.cur;
          }
        }
        const bp = f.basePoses?.[pid];
        if (bp && Array.isArray(bp.pos)) s.basePose = { pos: bp.pos.slice(), yaw: typeof bp.yaw === 'number' ? bp.yaw : 0 };
      }
    }
    out.push(snapshot(st));
  }
  return out;
}
function snapshot(st) {
  const o = {};
  for (const [pid, s] of Object.entries(st)) {
    o[pid] = {
      lamps: s.lamps.map((l) => ({ name: l.name, on: l.lit === true, color: (l.lit ? l.def.on : l.def.off).map(r5), emissive: (l.lit ? l.def.on : [0, 0, 0]).map(r5), ei: l.lit ? 1 : 0, opacity: r5(l.opacity) })),
      banks: s.banks.map((b) => ({ slots: b.slots.map((sl) => ({ name: sl.name, on: sl.lit === true, color: (sl.lit ? sl.def.on : sl.def.off).map(r5), glow: [...(sl.lit ? sl.def.on : [0, 0, 0]).map(r5), r5(sl.lit ? (sl.def.opacity ?? 1) : 1)] })) })),
      spins: s.spins.map((sp) => ({ key: sp.key, radius: sp.radius, repeat: sp.repeat, angle: r5(sp.angle), offset: r5(sp.offset) })),
      scrolls: s.scrolls.map((sc) => ({ key: sc.key, tiles: sc.tiles, offset: r5(sc.offset) })),
      beams: s.beams.map((b) => ({ name: b.name, emissive: b.emissive.map(r5) })),
      squashes: s.squashes.map((sq) => ({ signal: sq.signal, cur: r5(sq.cur), scaleY: r5(sq.scaleY), posY: r5(sq.posY) })),
      basePose: s.basePose ? { pos: s.basePose.pos, yaw: s.basePose.yaw } : null,
    };
  }
  return o;
}

// ---- 比对 ----
function compare(expected, actual, frames) {
  let checks = 0, failures = 0, maxAbsDelta = 0;
  const failureSamples = [];
  const fail = (k, pid, target, field, e, a) => {
    failures++;
    if (failureSamples.length < 60) failureSamples.push({ frame: k, tick: frames[k]?.tick, pid, target, field, expected: e, actual: a });
  };
  const num = (k, pid, target, field, e, a) => {
    checks++;
    if (typeof e !== 'number' || typeof a !== 'number') { fail(k, pid, target, field, e, a); return; }
    const d = Math.abs(e - a);
    if (d > maxAbsDelta) maxAbsDelta = d;
    if (d > TOL) fail(k, pid, target, field, e, a);
  };
  const vec = (k, pid, target, field, e, a) => {
    if (!Array.isArray(e) || !Array.isArray(a) || e.length !== a.length) { checks++; fail(k, pid, target, field, e, a); return; }
    for (let i = 0; i < e.length; i++) num(k, pid, target, `${field}[${i}]`, e[i], a[i]);
  };
  for (let k = 1; k < expected.length; k++) {
    const E = expected[k], A = actual[k];
    if (!A) { fail(k, '-', '-', 'missingActual', Object.keys(E).length, null); continue; }
    for (const pid of Object.keys(E)) {
      const e = E[pid], a = A[pid];
      if (!a) { fail(k, pid, '-', 'missingPart', true, false); continue; }
      e.lamps.forEach((l, i) => {
        const t = a.lamps?.[i], tn = `lamp:${l.name}`;
        if (!t || t.name !== l.name) { checks++; fail(k, pid, tn, 'identity', l.name, t?.name); return; }
        checks++; if (t.on !== l.on) fail(k, pid, tn, 'on', l.on, t.on);
        vec(k, pid, tn, 'color', l.color, t.color);
        vec(k, pid, tn, 'emissive', l.emissive, t.emissive);
        num(k, pid, tn, 'ei', l.ei, t.ei);
        num(k, pid, tn, 'opacity', l.opacity, t.opacity);
      });
      e.banks.forEach((b, bi) => {
        b.slots.forEach((s, i) => {
          const t = a.banks?.[bi]?.slots?.[i], tn = `bank${bi}:${s.name}`;
          if (!t || t.name !== s.name) { checks++; fail(k, pid, tn, 'identity', s.name, t?.name); return; }
          checks++; if (t.on !== s.on) fail(k, pid, tn, 'on', s.on, t.on);
          vec(k, pid, tn, 'color', s.color, t.color);
          vec(k, pid, tn, 'glow', s.glow, t.glow);
        });
      });
      e.spins.forEach((s, i) => {
        const t = a.spins?.[i], tn = `spin:${s.key}`;
        if (!t || t.key !== s.key) { checks++; fail(k, pid, tn, 'identity', s.key, t?.key); return; }
        num(k, pid, tn, 'angle', s.angle, t.angle);
        num(k, pid, tn, 'repeat', s.repeat, t.repeat);
        num(k, pid, tn, 'offset', s.offset, t.offset);
      });
      e.scrolls.forEach((s, i) => {
        const t = a.scrolls?.[i], tn = `scroll:${s.key}`;
        if (!t || t.key !== s.key) { checks++; fail(k, pid, tn, 'identity', s.key, t?.key); return; }
        num(k, pid, tn, 'offset', s.offset, t.offset);
      });
      e.beams.forEach((b, i) => {
        const t = a.beams?.[i], tn = `beam:${b.name}`;
        if (!t || t.name !== b.name) { checks++; fail(k, pid, tn, 'identity', b.name, t?.name); return; }
        vec(k, pid, tn, 'emissive', b.emissive, t.emissive);
      });
      e.squashes.forEach((s, i) => {
        const t = a.squashes?.[i], tn = `squash:${s.signal}`;
        if (!t) { checks++; fail(k, pid, tn, 'identity', s.signal, null); return; }
        num(k, pid, tn, 'cur', s.cur, t.cur);
        num(k, pid, tn, 'scaleY', s.scaleY, t.scaleY);
        num(k, pid, tn, 'posY', s.posY, t.posY);
      });
      checks++;
      const eb = e.basePose, ab = a.basePose;
      if ((eb == null) !== (ab == null)) fail(k, pid, 'basePose', 'presence', eb, ab);
      else if (eb) { vec(k, pid, 'basePose', 'pos', eb.pos, ab.pos); num(k, pid, 'basePose', 'yaw', eb.yaw, ab.yaw); }
    }
  }
  return { checks, failures, maxAbsDelta: r5(maxAbsDelta), failureSamples };
}

// ---- BEFORE failures：语义需求 vs 实测零响应 ----
function beforeFailures() {
  const views = ['lamps-stack', 'lamps-buttons', 'sensors', 'conveyor', 'chain', 'roller-close', 'chain-close'];
  let checks = 0, failures = 0;
  const details = [];
  const metDetails = [];
  const demand = (view, pid, what, met, evidence) => {
    checks++;
    if (!met) { failures++; details.push({ view, pid, demand: what, met, evidence }); }
    else metDetails.push({ view, pid, demand: what, met, evidence });
  };
  for (const v of views) {
    const file = `evidence/before-${v}.json`;
    if (!existsSync(file)) continue;
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (!j.samples || j.samples.length < 2) continue;
    const [s0, s1] = j.samples;
    const f0 = s0.frame, f1 = s1.frame;
    const p0 = new Map(s0.probe.map((p) => [p.partId, p.meshes]));
    const p1 = new Map(s1.probe.map((p) => [p.partId, p.meshes]));
    for (const [pid, meshes] of p1) {
      const pkg = pkgOf.get(pid);
      const m0 = p0.get(pid) ?? [];
      const same = JSON.stringify(m0) === JSON.stringify(meshes);
      const anyEmissive = meshes.some((m) => (m.e ?? []).some((x) => x !== 0));
      const ls0 = f0.lamps?.[pid] ?? {}, ls1 = f1.lamps?.[pid] ?? {};
      // 灯：亮灯需求 → 部件应出现非零自发光； toggling 需求 → 网格状态应变化
      const lampNames = pkg === 'dt.stack-light' ? STACK_SLOTS.map((s) => s.name)
        : pkg === 'dt.pallet-dispenser' ? DISPENSER_SLOTS.map((s) => s.name)
        : Object.keys(LAMP_DEFS[pkg] ?? {});
      if (pkg === 'dt.push-button') lampNames.push('cap');
      for (const name of lampNames) {
        if (ls1[name] === true) demand(v, pid, `lamp ${name} on → emissive≠0`, anyEmissive, 'all mesh e=[0,0,0]');
        if (ls0[name] !== ls1[name]) demand(v, pid, `lamp ${name} toggle → state change`, !same, 'meshes identical');
      }
      // 全灭需求：导出 GLB 可能烘焙了旧发光（pt_157 cap off 却 e≠0）——全 off 时部件应无自发光
      if (lampNames.length && pkg !== 'dt.stack-light' && pkg !== 'dt.pallet-dispenser' && lampNames.every((n) => ls1[n] !== true)) {
        demand(v, pid, 'all lamps off → emissive=0', !anyEmissive, 'baked emissive persists while channel off');
      }
      if (pkg === 'dt.stack-light' || pkg === 'dt.pallet-dispenser') {
        const anyOn = Object.values(ls1).some((x) => x === true);
        if (anyOn) demand(v, pid, 'bank lit → glow/instanceColor response', meshes.some((m) => m.glow !== 0) || !same, 'glow=0, ic static');
      }
      // 辊道自转：v≠0 → tube 实例矩阵或纹理 offset 应变化
      if (pkg === 'dt.roller-conveyor' || pkg === 'dt.turntable-conveyor') {
        const key = pkg === 'dt.roller-conveyor' ? 'speed' : 'rollerSpeed';
        const v1 = speedOf(f1, pid, key);
        if (v1 !== 0) {
          const tubes1 = meshes.filter((m) => m.v === 576), tubes0 = m0.filter((m) => m.v === 576);
          const moved = JSON.stringify(tubes1.map((m) => m.m0)) !== JSON.stringify(tubes0.map((m) => m.m0)) || tubes1.some((m) => m.off != null);
          demand(v, pid, `spin ${key}=${v1} → roller rotation/offset`, moved, 'm0 static, off=null');
        }
      }
      // 链 UV：v≠0 → chain 纹理 offset 应变化
      if (pkg === 'dt.chain-transfer') {
        const v1 = speedOf(f1, pid, 'speed');
        if (v1 !== 0) {
          const c1 = meshes.find((m) => m.off != null), c0 = m0.find((m) => m.off != null);
          demand(v, pid, `chain speed=${v1} → UV offset scroll`, !!c1 && !!c0 && JSON.stringify(c1.off) !== JSON.stringify(c0.off), `off ${JSON.stringify(c0?.off)}→${JSON.stringify(c1?.off)}`);
        }
      }
      // beamHits：命中 → 传感面自发光
      const lanes = f1.beams?.[pid];
      if (lanes && anyHit(lanes)) {
        if (pkg === 'dt.flex-conveyor') {
          const hitLanes = Object.entries(lanes).filter(([, b]) => b?.hit === true).map(([n]) => n);
          demand(v, pid, `beamHits ${hitLanes.join(',')} → eye emissive`, anyEmissive, 'eyes e=[0,0,0]');
        } else if (pkg === 'dt.diffuse-sensor' || pkg === 'dt.light-curtain') {
          demand(v, pid, 'beamHits hit → sensor face emissive', anyEmissive, 'face e=[0,0,0]');
        }
      }
    }
  }
  return { checks, failures, details, metDetails };
}

// ---- 主流程 ----
const FRAME_API = 'http://127.0.0.1:4174/api/frame';
const post = (kind) => fetch('http://127.0.0.1:4174/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind }) });
const tickOf = async () => Number((await (await fetch(FRAME_API)).json()).tick);

// 复位后运行时可能停在首帧不动。录一条静止序列会让 parity 退化成"零差分的自我重复"：
// checks 二十多万、failures 0、maxAbsDelta 0，看着全绿其实什么都没验。所以先确认真的在推进。
async function waitAdvancing(limitMs = 25000) {
  let prev = await tickOf();
  const t0 = Date.now();
  while (Date.now() - t0 < limitMs) {
    await new Promise((r) => setTimeout(r, 500));
    const now = await tickOf();
    if (now !== prev) return;
    if (Date.now() - t0 > limitMs / 2) await post('resume');
    prev = now;
  }
  throw new Error(`parity 前置检查失败：复位后 tick 仍停在 ${prev}，拒绝录制静止序列（那会给出虚假的 0 failures）`);
}

async function record() {
  await post('reset');
  await new Promise((r) => setTimeout(r, 3000));
  await waitAdvancing();
  const frames = [];
  for (let i = 0; i < N; i++) {
    const f = await (await fetch('http://127.0.0.1:4174/api/frame')).json();
    const raw = f.raw ?? {};
    frames.push({
      tick: f.tick, clock: f.clock,
      values: raw.values ?? {}, lamps: raw.lamps ?? {}, beamHits: raw.beamHits ?? {},
      basePoses: raw.basePoses ?? {}, conveyorSpeeds: raw.conveyorSpeeds ?? {},
      displays: raw.displays ?? {}, copySpeeds: raw.copySpeeds ?? {},
    });
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
  const seq = { recordedAt: new Date().toISOString(), intervalMs: INTERVAL, frames };
  writeFileSync('evidence/rig-frame-sequence.json', JSON.stringify(seq));
  console.log(`recorded ${frames.length} frames tick ${frames[0].tick}→${frames[frames.length - 1].tick}`);
  if (frames[frames.length - 1].tick <= frames[0].tick) throw new Error('parity 录像无效：整段序列 tick 未前进，回放必然零差分');
  return frames;
}

function makeAction(frames) {
  const body = `(async () => {
  const frames = ${JSON.stringify(frames)};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  let rig = null;
  while (Date.now() - t0 < 80000) {
    const r = window.twin?.rig;
    if (r && r.probe().initialized && Object.keys(r.probe().parts || {}).length) { rig = r; break; }
    await wait(500);
  }
  if (!rig) return JSON.stringify({ error: 'rig not ready' });
  await fetch('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'pause' }) });
  await wait(400);
  rig.setEnabled(false);
  // 初值先用回放序列首帧归一（灯/银行等状态通道）；spin 为积分通道 dt=0 不改角度，
  // 其页内历史角度由期望引擎同取 initial 而起算，故抵消。角度舍入放大问题在 probe 精度侧解决（1e-7）。
  rig.step(frames[0], 0);
  const initial = rig.probe().parts;
  const prev = {};
  for (const [k, v] of Object.entries(initial)) prev[k] = JSON.stringify(v);
  const deltas = [];
  for (let k = 1; k < frames.length; k++) {
    const dt = (frames[k].tick - frames[k - 1].tick) / 60;
    rig.step(frames[k], dt);
    const p = rig.probe().parts;
    const d = {};
    for (const [pid, v] of Object.entries(p)) { const s = JSON.stringify(v); if (s !== prev[pid]) { d[pid] = v; prev[pid] = s; } }
    if (Object.keys(d).length) deltas.push([k, d]);
  }
  rig.setEnabled(true);
  await fetch('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'resume' }) });
  return JSON.stringify({ initial, deltas, counts: rig.counts, gaps: rig.gaps, frames: frames.length });
})()`;
  writeFileSync('tools/actions/parity-rig.js', body);
}

function runAction() {
  const res = spawnSync(process.execPath, ['tools/capture_viewer_cdp.mjs', 'http://127.0.0.1:4174/', 'evidence/parity-rig.png', '60000', '@tools/actions/parity-rig.js'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  writeFileSync('evidence/parity-rig.log', res.stdout + '\n' + res.stderr);
  if (res.status !== 0) throw new Error('capture failed: ' + res.status + ' ' + res.stderr.slice(0, 500));
  const line = (res.stdout || '').split('\n').find((l) => l.startsWith('ACTION_RESULT '));
  if (!line) throw new Error('no ACTION_RESULT; see evidence/parity-rig.log');
  const outer = JSON.parse(line.slice('ACTION_RESULT '.length));
  const data = typeof outer.actionResult === 'string' ? JSON.parse(outer.actionResult) : outer.actionResult;
  if (!data || data.error) throw new Error('action error: ' + JSON.stringify(data).slice(0, 300));
  return data;
}

function fold(initial, deltas, n) {
  const byK = new Map(deltas.map(([k, d]) => [k, d]));
  const series = [initial];
  let cur = initial;
  for (let k = 1; k < n; k++) {
    const d = byK.get(k);
    if (d) cur = { ...cur, ...d };
    series.push(cur);
  }
  return series;
}

const frames = SKIP_RECORD ? JSON.parse(readFileSync('evidence/rig-frame-sequence.json', 'utf8')).frames : await record();
makeAction(frames);
console.log('action written, running capture…');
const data = runAction();
console.log(`browser returned initial ${Object.keys(data.initial).length} parts, ${data.deltas.length} delta frames`);
if (!SKIP_RECORD && data.deltas.length === 0) throw new Error('parity 回放零差分：序列静止或被冻结，比对结果无意义');
const actual = fold(data.initial, data.deltas, frames.length);
const expected = buildExpected(data.initial, frames);
const after = compare(expected, actual, frames);
const before = beforeFailures();
const report = {
  generatedAt: new Date().toISOString(),
  method: 'same /api/frame sequence; dt=tickDiff/60; Node-independent 引擎-formula expected vs twin rig.step+probe; tolerance 2e-5 (probe rounds 1e5)',
  sequence: { file: 'evidence/rig-frame-sequence.json', frames: frames.length, tickRange: [frames[0].tick, frames[frames.length - 1].tick] },
  after: { checks: after.checks, failures: after.failures, maxAbsDelta: after.maxAbsDelta, failureSamples: after.failureSamples },
  before: { checks: before.checks, failures: before.failures, details: before.details.slice(0, 80), met: before.metDetails, note: 'met 项为瞬时巧合：导出 GLB 把 pt_156 cap 的 emissive 烘焙成了导出时刻的点亮色（静态、不随通道变化），全灭部件 emissive 本为 0；时间响应类需求全部未 met（见 details）。' },
  counts: data.counts,
  gaps: data.gaps,
};
writeFileSync('evidence/parity-rig-appliers.json', JSON.stringify(report, null, 1));
console.log(`AFTER checks=${after.checks} failures=${after.failures} maxAbsDelta=${after.maxAbsDelta}`);
console.log(`BEFORE checks=${before.checks} failures=${before.failures}`);
if (after.failureSamples.length) console.log('failure samples:', JSON.stringify(after.failureSamples.slice(0, 10), null, 1));