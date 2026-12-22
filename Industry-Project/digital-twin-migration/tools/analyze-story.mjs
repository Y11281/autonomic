// 从权威整场录制 evidence/reference-story-timeline.json 提炼驱动时间线（零发明：全部来自参考基线自身 headless 演示）。
// 输出 evidence/reference-story-analysis.json + 控制台可读摘要。语义映射来自 src/editor/demo/demoReference.ts（ST 参考）。
import { readFileSync, writeFileSync } from 'node:fs';

const d = JSON.parse(readFileSync('evidence/reference-story-timeline.json', 'utf8'));
const pe = d.phaseEvents;
const de = d.deviceEvents;
const cargo = d.cargo;

const seq = (v) => pe.filter((e) => e.key === v).map((e) => [round(e.t), e.value]);
const round = (x, n = 2) => Math.round(x * 10 ** n) / 10 ** n;

// ---- AGV 运动段：basePoses 变化超过阈值即视为运动；合并连续运动为段 ----
function agvSegments(id) {
  const ev = de.filter((e) => e.key === `${id}:basePoses`);
  const segs = [];
  let prev = null; let prevYaw = 0; let prevT = null; let start = null; let lastMove = null; let from = null;
  const close = () => { if (start !== null) { segs.push({ from: round3(from), to: round3(prev), t0: round(start), t1: round(lastMove) }); start = null; } };
  for (const e of ev) {
    const p = e.value.pos; const yaw = e.value.yaw;
    // basePoses 是事件源（停驻不发事件）：相邻事件时间差 > 1s 说明中间停驻过，先收段。
    if (prevT !== null && e.t - prevT > 1.0) close();
    if (prev) {
      const dist = Math.hypot(p[0] - prev[0], p[2] - prev[2]);
      const dyaw = Math.abs(yaw - prevYaw);
      const moving = dist > 1e-4 || dyaw > 1e-4;
      if (moving) { if (start === null) { start = e.t; from = prev; } lastMove = e.t; }
      else close();
    }
    prev = p; prevYaw = yaw; prevT = e.t;
  }
  close();
  return { home: ev[0]?.value, final: ev[ev.length - 1]?.value, segments: segs };
}
const round3 = (p) => p ? [round(p[0], 3), round(p[1], 3), round(p[2], 3)] : null;

// ---- 输送机运行窗口：conveyorSpeeds 非零段 ----
function conveyorWindows(id) {
  const ev = de.filter((e) => e.key === `${id}:conveyorSpeeds`);
  const wins = []; let on = null; let speed = 0;
  for (const e of ev) {
    const s = Number(e.value);
    if (Math.abs(s) > 1e-6 && on === null) { on = e.t; speed = s; }
    else if (Math.abs(s) <= 1e-6 && on !== null) { wins.push({ t0: round(on), t1: round(e.t), speed: round(speed, 3) }); on = null; }
  }
  if (on !== null) wins.push({ t0: round(on), t1: round(ev[ev.length - 1].t), speed: round(speed, 3) });
  return wins;
}

// ---- 机器人关节活动：pt_160 joints 变化密度（每秒是否有变化）----
function robotActivity(id) {
  const ev = de.filter((e) => e.key === `${id}:joints`);
  return { changes: ev.length, first: ev[0]?.t, last: ev[ev.length - 1]?.t };
}

// ---- 故事终点：货物计数最后变化 + 之后静默 ----
const countEv = cargo.countEvents;
const lastCount = countEv[countEv.length - 1];
const spawns = cargo.spawns;
const initialIds = new Set(cargo.initialIds || []);
const laterSpawns = spawns.filter((s) => !initialIds.has(s.id));
const laterBoxSpawns = laterSpawns.filter((s) => s.kind === 0);
const laterPalletSpawns = laterSpawns.filter((s) => s.kind === 1);
const processInitialMoved = (cargo.entities || []).filter((e) => initialIds.has(e.id) && e.maxDisplacement > 0.05);

// ---- 单箱旅程：tracked box id=1 的 band 跨越 ----
function journey(tr) {
  const out = []; let prev = null;
  for (const s of tr) {
    const [x, y, z] = s.p;
    const band = x < 2.2 ? 'west_infeed' : x < 5.3 ? 'pick_zone' : x < 12.5 ? 'east_outfeed' : 'rack';
    if (!prev || band !== prev) { out.push({ t: round(s.t), band, pos: [round(x), round(y), round(z)] }); prev = band; }
  }
  return out;
}

const analysis = {
  source: 'evidence/reference-story-timeline.json (reference baseline own headless demo, 1400s, acceptance ok=true)',
  semanticsFrom: 'src/editor/demo/demoReference.ts PALLETIZER_ST + PALLET_TRUCK_LD; demoScenes.ts SUPPLY_ROUTE/RACK_ROUTE',
  sim: d.sim,
  acceptance: d.acceptance.checks.map((c) => ({ ok: c.ok, detail: c.detail })),
  casesPerLayer: 5,
  courses: 3,
  casesPerCompletedPallet: 15,
  supplyStack: 8, supplySlots: 2,
  phase: {
    'Main.Step(robot pick/place)': seq('Main.Step'),
    'Main.OutStep(pallet outfeed)': seq('Main.OutStep'),
    'Main.Truck.Step(rack AGV pt_216)': seq('Main.Truck.Step'),
    'Main.Supply.Step(supply AGV pt_217)': seq('Main.Supply.Step'),
    'Main.layerStep(layer done pulses)': seq('Main.layerStep'),
    RowReady: seq('RowReady'), LayerReady: seq('LayerReady'), PalletReady: seq('PalletReady'),
    WrapStart: seq('WrapStart'), WrapDone: seq('WrapDone'), TurnDone: seq('TurnDone'),
  },
  cycles: {
    robotLayerPicks: pe.filter((e) => e.key === 'Main.Step' && e.value === 10).length,
    outfeedStartsAfterInitial: pe.filter((e) => e.key === 'Main.OutStep' && e.value === 100).length,
    outfeedStartsIncludingInitial: pe.filter((e) => e.key === 'Main.OutStep' && e.value === 100).length + 1,
    rackTrips: agvSegments('pt_216').segments.length,
    supplyTrips: agvSegments('pt_217').segments.length,
  },
  agv: { pt_216_rack: agvSegments('pt_216'), pt_217_supply: agvSegments('pt_217') },
  conveyors: Object.fromEntries(['pt_1', 'pt_2', 'pt_149', 'pt_151', 'pt_162', 'pt_179', 'pt_205', 'pt_207', 'pt_209', 'pt_210'].map((id) => [id, conveyorWindows(id)])),
  robot: robotActivity('pt_160'),
  cargo: {
    summary: cargo.summary,
    totalFirstSeen: spawns.length,
    laterFirstSeen: laterSpawns.length,
    laterBoxSpawns: laterBoxSpawns.length,
    laterPalletSpawns: laterPalletSpawns.length,
    initialProcessMoved: processInitialMoved.length,
    initialProcessMovedBoxes: processInitialMoved.filter((e) => e.kind === 0).length,
    initialProcessMovedPallets: processInitialMoved.filter((e) => e.kind === 1).length,
    initialCount: countEv[0]?.value, finalCount: lastCount?.value, lastCountChangeT: lastCount?.t,
    lastDeviceEventT: de[de.length - 1]?.t,
    box1Journey: journey(cargo.trajectories['1'] || []),
    pallet140Journey: journey(cargo.trajectories['140'] || []),
    box1Spawn: spawns.find((s) => s.id === 1), box1Final: cargo.trajectories['1']?.slice(-1)[0],
  },
};
writeFileSync('evidence/reference-story-analysis.json', JSON.stringify(analysis, null, 2));

// ---- 可读摘要 ----
console.log('=== 故事规模 ===');
console.log('仿真时长', d.sim.duration, 's; 验收', d.acceptance.ok ? 'PASS' : 'FAIL');
console.log('首帧', countEv[0]?.value, '件；后续首见: 箱', laterBoxSpawns.length, '+ 托盘', laterPalletSpawns.length, '=', laterSpawns.length, '件；终态', lastCount?.value, '(最后变化 t=' + lastCount?.t + 's)');
console.log('初始货物中位移 >0.05m:', processInitialMoved.length, '件；5 箱/层 × COURSES=3 = 15 箱/完成托；供给堆 8 托/堆 × 2 堆');
console.log('循环: 机器人层拾取', analysis.cycles.robotLayerPicks, '次；出托启动（含初始）', analysis.cycles.outfeedStartsIncludingInitial, '次；上架', analysis.cycles.rackTrips, '趟；供给', analysis.cycles.supplyTrips, '趟');
console.log('\n=== 供给叉车 pt_217 (送空托到 dispenser) ===');
console.log('home', JSON.stringify(analysis.agv.pt_217_supply.home), 'final', JSON.stringify(analysis.agv.pt_217_supply.final));
console.log('运动段数', analysis.agv.pt_217_supply.segments.length);
for (const s of analysis.agv.pt_217_supply.segments.slice(0, 12)) console.log('  ', s.t0, '→', s.t1, 's  from', s.from, 'to', s.to);
console.log('\n=== 上架叉车 pt_216 (送满托到 rack) ===');
console.log('home', JSON.stringify(analysis.agv.pt_216_rack.home), 'final', JSON.stringify(analysis.agv.pt_216_rack.final));
console.log('运动段数', analysis.agv.pt_216_rack.segments.length);
for (const s of analysis.agv.pt_216_rack.segments.slice(0, 16)) console.log('  ', s.t0, '→', s.t1, 's  from', s.from, 'to', s.to);
console.log('\n=== 机器人 pt_160 ===', JSON.stringify(analysis.robot));
console.log('\n=== 单箱旅程 box id=1 ===');
for (const m of analysis.cargo.box1Journey) console.log('  t=' + m.t, m.band, m.pos);
console.log('  spawn→rack =', analysis.cargo.box1Journey.find((m) => m.band === 'rack')?.t, 's');
console.log('\n=== 托盘旅程 pallet id=140 ===');
for (const m of analysis.cargo.pallet140Journey) console.log('  t=' + m.t, m.band, m.pos);
console.log('\n=== 输送机运行窗口(前几段) ===');
for (const [id, w] of Object.entries(analysis.conveyors)) console.log('  ', id, '段数', w.length, '首段', JSON.stringify(w[0]), '末段', JSON.stringify(w[w.length - 1]));
console.log('\nwrote evidence/reference-story-analysis.json');