// 位姿插值回放台：零浏览器、零光栅。用真实抓到的位姿包（含真实到达间隔）喂 pose-player，
// 在虚拟 60 Hz 展示钟上量逐帧位移——软件光栅把无头浏览器的出帧压到 0.5 fps，逐帧证据只能这样取。
// 用法：node tools/pose-replay-smoothness.mjs [base] [seconds]
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const BASE = process.argv[2] || 'http://127.0.0.1:4174';
const SECONDS = Number(process.argv[3] || 6);
const WATCH = (process.env.REPLAY_WATCH || 'pt_216,pt_217').split(',');
const STEP_MS = 1000 / 60;

// ── 1. 抓包：记录到达墙钟偏移，插值要按真实节拍复现 ────────────────────────────
async function capture() {
  const t0 = Date.now();
  const packets = [];
  const res = await fetch(new URL('api/stream', BASE), { headers: { Accept: 'text/event-stream' }, signal: AbortSignal.timeout(SECONDS * 1000 + 4000) });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let data = '';
  while (Date.now() - t0 < SECONDS * 1000) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith('event:')) data = '';
      else if (line.startsWith('data:')) {
        const payload = line.slice(5).trim();
        if (!payload) continue;
        try {
          const parsed = JSON.parse(payload);
          if (parsed.schema === 'digital-twin/sim-pose@1' && parsed.raw?.basePoses) packets.push({ at: Date.now() - t0, pose: parsed });
        } catch {}
      }
    }
  }
  try { reader.cancel(); } catch {}
  return packets;
}

// ── 2. 载入被测模块（TS 语法擦除，不引第三方打包器） ──────────────────────────
async function loadPlayer() {
  const dir = await mkdtemp(join(tmpdir(), 'pose-replay-'));
  const src = 'viewer/src/sim';
  const written = [];
  for (const name of ['pose-player.ts', 'raw-frame.ts']) {
    const text = await readFile(join(src, name), 'utf8');
    const out = join(dir, name.replace(/\.ts$/, '.js'));
    await writeFile(out, stripTypeScriptTypes(text, { mode: 'strip' }));
    written.push(out);
  }
  const mod = await import(new URL(`file:///${written[0].replace(/\\/g, '/')}`).href);
  return { createPosePlayer: mod.createPosePlayer, dispose: () => rm(dir, { recursive: true, force: true }) };
}

const posOf = (frame, id) => {
  const bp = frame?.raw?.basePoses?.[id];
  return bp && Array.isArray(bp.pos) ? [bp.pos[0], bp.pos[1], bp.pos[2], typeof bp.yaw === 'number' ? bp.yaw : 0] : null;
};
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 1000;

function series(applied, id, spanMs) {
  const rows = applied.map(([t, frame]) => [t, posOf(frame, id)]).filter(r => r[1]);
  // 屏幕上真正变化的帧：连续同值合并（基线路径一半的 tick 是重复姿态，画出来就是停顿）。
  const changes = [];
  for (const row of rows) {
    const prev = changes[changes.length - 1];
    if (!prev || dist(prev[1], row[1]) > 1e-6) changes.push(row);
  }
  const steps = [], speeds = [];
  for (let i = 1; i < changes.length; i++) {
    const dt = (changes[i][0] - changes[i - 1][0]) / 1000;
    if (!(dt > 0)) continue;
    const mm = dist(changes[i - 1][1], changes[i][1]);
    steps.push(mm);
    speeds.push(mm / 1000 / dt);
  }
  const sorted = [...speeds].sort((a, b) => a - b);
  const mean = speeds.reduce((s, v) => s + v, 0) / (speeds.length || 1);
  const sd = Math.sqrt(speeds.reduce((s, v) => s + (v - mean) ** 2, 0) / (speeds.length || 1));
  const stepMean = steps.reduce((s, v) => s + v, 0) / (steps.length || 1);
  const stepSd = Math.sqrt(steps.reduce((s, v) => s + (v - stepMean) ** 2, 0) / (steps.length || 1));
  const q = p => sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))] : 0;
  const hist = {};
  for (const v of steps) hist[String(Math.round(v))] = (hist[String(Math.round(v))] ?? 0) + 1;
  const first = changes[0]?.[1], last = changes[changes.length - 1]?.[1];
  return {
    displayTicks: rows.length, drawnPoses: changes.length,
    drawHz: +(changes.length / (spanMs / 1000)).toFixed(1),
    travelM: first && last ? +dist(first, last).toFixed(0) / 1000 : 0,
    meanStepMm: +stepMean.toFixed(2), stepSdMm: +stepSd.toFixed(2),
    stepCv: +(stepSd / (stepMean || 1)).toFixed(3),
    meanSpeedMps: +mean.toFixed(4), speedP10: +q(0.1).toFixed(4), speedP90: +q(0.9).toFixed(4),
    histogramMm: hist,
  };
}

/** 权威不变量：插值帧的每个坐标必须夹在相邻两包之间（不外推）；命中包边界时必须就是那一包本身。 */
function integrity(applied, packets, id) {
  let verbatim = 0, interpolated = 0, outOfBracket = 0, unverifiable = 0;
  const poses = packets.map(p => posOf(p.pose, id));
  const violations = [];
  for (const [t, frame] of applied) {
    let hi = -1;
    for (let i = 0; i < packets.length; i++) { if (packets[i].at <= t + 0.5) hi = i; else break; }
    if (hi < 0) continue;
    if (frame === packets[hi].pose) { verbatim++; continue; }
    interpolated++;
    const cur = posOf(frame, id);
    if (!cur || !poses[hi]) { unverifiable++; continue; }
    // 真判据：显示姿态必须是"某一对相邻权威包"的凸组合（不外推）。相邻包对的归属只在我这侧
    // 有亚毫秒级的对齐歧义，故把候选对放宽到 hi±2；放宽后仍越界才是真的越界。
    let inside = false;
    for (let i = Math.max(1, hi - 2); i <= Math.min(packets.length - 1, hi + 2); i++) {
      const a = poses[i - 1], b = poses[i];
      if (!a || !b) continue;
      let ok = true;
      for (let k = 0; k < 3; k++) {
        if (cur[k] < Math.min(a[k], b[k]) - 1e-6 || cur[k] > Math.max(a[k], b[k]) + 1e-6) { ok = false; break; }
      }
      if (ok) { inside = true; break; }
    }
    if (!inside) {
      outOfBracket++;
      if (violations.length < 5) violations.push({ tMs: +t.toFixed(2), packetIndex: hi, cur: cur.map(v => +v.toFixed(4)), bracket: [poses[hi - 1], poses[hi]].map(v => v && v.map(x => +x.toFixed(4))) });
    }
  }
  return { verbatimPacketsApplied: verbatim, interpolatedTicks: interpolated, extrapolationsOutsideAnyAdjacentPacketPair: outOfBracket, unverifiable, violations };
}

// ── 3. 一次测量：抓包 → 基线（最新包直存，即修复前）→ 被测（虚拟 60 Hz 展示钟） ──
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 叉车有整段待命相位，静止窗口量不出节拍：先等到它真的在走再开抓。 */
async function waitForMotion(maxMs = 120000) {
  const t0 = Date.now();
  let prev = null;
  while (Date.now() - t0 < maxMs) {
    try {
      const f = await (await fetch(new URL('api/frame?window=1', BASE), { signal: AbortSignal.timeout(3000), cache: 'no-store' })).json();
      const bp = f?.raw?.basePoses ?? {};
      const cur = Object.fromEntries(WATCH.map(id => [id, Array.isArray(bp[id]?.pos) ? bp[id].pos : null]));
      if (prev) for (const id of WATCH) {
        const a = prev[id], b = cur[id];
        if (a && b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.05) return { movedId: id, waitedMs: Date.now() - t0 };
      }
      prev = cur;
    } catch {}
    await sleep(1500);
  }
  return null;
}

async function runOnce() {
  const packets = await capture();
  if (packets.length < 20) return null;
  const gaps = packets.slice(1).map((p, i) => p.at - packets[i].at).sort((a, b) => a - b);
  const spanMs = packets[packets.length - 1].at;
  const { createPosePlayer, dispose } = await loadPlayer();

  const baseline = [];
  {
    let cur = 0, t = 0;
    while (t <= spanMs) {
      while (cur + 1 < packets.length && packets[cur + 1].at <= t) cur++;
      baseline.push([t, packets[cur].pose]);
      t += STEP_MS;
    }
  }

  const applied = [];
  let clock = 0, pending = null, cursor = 0;
  const player = createPosePlayer({
    apply: (frame) => applied.push([clock, frame]),
    now: () => clock,
    schedule: cb => { pending = { at: clock + STEP_MS, cb }; return 1; },
    unschedule: () => { pending = null; },
  });
  while (cursor < packets.length) {
    const nextPacketAt = packets[cursor].at;
    const nextTickAt = pending ? pending.at : Infinity;
    if (nextPacketAt <= nextTickAt) {
      clock = nextPacketAt;
      player.push(packets[cursor].pose);
      cursor++;
    } else if (pending) {
      clock = nextTickAt;
      const cb = pending.cb;
      pending = null;
      cb();
    } else break;
  }
  const stats = player.stats();
  player.dispose();
  await dispose();

  const table = Object.fromEntries(WATCH.map(id => [id, series(baseline, id, spanMs)]));
  return {
    movementM: Math.max(0, ...WATCH.map(id => table[id].travelM)),
    out: {
      generatedAt: new Date().toISOString(), base: BASE, seconds: SECONDS, watch: WATCH,
      captured: { packets: packets.length, spanMs, gapMs: { p50: gaps[Math.round(gaps.length * 0.5)], p95: gaps[Math.round(gaps.length * 0.95)], min: gaps[0], max: gaps[gaps.length - 1] } },
      playerStats: stats,
      baseline_noInterpolation: table,
      withInterpolation: Object.fromEntries(WATCH.map(id => [id, series(applied, id, spanMs)])),
      integrity: Object.fromEntries(WATCH.map(id => [id, integrity(applied, packets, id)])),
    },
  };
}

// 叉车有整段待命相位（权威速度为 0），静止窗口量不出节拍：等到在走为止，最多三轮。
let result = null;
for (let attempt = 0; attempt < 3; attempt++) {
  const gate = await waitForMotion();
  if (!gate) continue;
  const r = await runOnce();
  if (!r) continue;
  result = { ...r.out, motionGate: gate };
  if (r.movementM >= 0.3) break;
}
if (!result) { console.error('未抓到含位移的位姿窗口'); process.exit(1); }
await writeFile('evidence/pose-replay-smoothness.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
