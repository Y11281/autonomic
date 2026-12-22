// 短时、零浏览器、单连接探针：实测 ① 仿真钟相对墙钟的速率 ② 位姿通道到达节拍与 tick 步进
// ③ 整机位姿（AGV）逐包的位移/转角增量。只读，不发命令，不启浏览器。
const BASE = process.argv[2] || 'http://127.0.0.1:4174';
const SECONDS = Number(process.argv[3] || 8);

function pctl(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)));
  return sorted[i];
}
const stats = (a, digits = 2) => {
  const s = [...a].sort((x, y) => x - y);
  const mean = s.reduce((x, y) => x + y, 0) / (s.length || 1);
  const q = (v) => (v === null ? null : Number(v.toFixed(digits)));
  return { n: s.length, mean: q(mean), p50: q(pctl(s, 0.5)), p95: q(pctl(s, 0.95)), p99: q(pctl(s, 0.99)), min: q(s[0]), max: q(s[s.length - 1]) };
};

async function healthRate() {
  const samples = [];
  for (let i = 0; i < 6; i++) {
    const t0 = Date.now();
    const h = await (await fetch(`${BASE}/api/health`)).json();
    samples.push({ wall: h.uptimeS, clock: h.clock, tick: h.tick, at: t0 });
    await new Promise((r) => setTimeout(r, 400));
  }
  const a = samples[0], b = samples[samples.length - 1];
  const dWall = (b.at - a.at) / 1000;
  return {
    wallElapsedS: Number(dWall.toFixed(3)),
    simElapsedS: Number((b.clock - a.clock).toFixed(3)),
    rate: Number(((b.clock - a.clock) / dWall).toFixed(4)),
    ticks: b.tick - a.tick,
    tickHz: Number(((b.tick - a.tick) / dWall).toFixed(2)),
  };
}

async function poseStream() {
  const t0 = Date.now();
  const res = await fetch(`${BASE}/api/stream`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const poseAt = [];
  const poseTick = [];
  const frameTick = [];
  const track = new Map(); // partId → [{dt, dpos, dyaw}]
  const prev = new Map();
  let events = 0;
  let dupTick = 0;
  while (Date.now() - t0 < SECONDS * 1000) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const mEvent = /^event: (.+)$/m.exec(chunk);
      const mData = /^data: (.+)$/m.exec(chunk);
      if (!mEvent || !mData) continue;
      const kind = mEvent[1];
      let payload;
      try { payload = JSON.parse(mData[1]); } catch { continue; }
      events++;
      if (kind === 'pose') {
        const at = Date.now() - t0;
        if (poseTick.length && payload.tick === poseTick[poseTick.length - 1]) dupTick++;
        poseAt.push(at);
        poseTick.push(payload.tick);
        const bp = payload.raw?.basePoses ?? {};
        for (const [id, pose] of Object.entries(bp)) {
          const p = prev.get(id);
          if (p) {
            const dxy = Math.hypot(pose.pos[0] - p.pos[0], pose.pos[2] - p.pos[2]);
            const dyaw = Math.abs(pose.yaw - p.yaw);
            if (dxy > 1e-6 || dyaw > 1e-6) {
              if (!track.has(id)) track.set(id, { dxy: [], dyaw: [], dTick: [] });
              const t = track.get(id);
              t.dxy.push(dxy); t.dyaw.push(dyaw); t.dTick.push(payload.tick - p.tick);
            }
          }
          prev.set(id, { ...pose, tick: payload.tick });
        }
      } else if (kind === 'frame') {
        frameTick.push(payload.tick ?? payload.raw?.tick ?? null);
      }
    }
  }
  reader.cancel().catch(() => {});
  const gaps = [];
  for (let i = 1; i < poseAt.length; i++) gaps.push(poseAt[i] - poseAt[i - 1]);
  const tickSteps = [];
  for (let i = 1; i < poseTick.length; i++) tickSteps.push(poseTick[i] - poseTick[i - 1]);
  const per = {};
  for (const [id, t] of track) {
    const last = t.dxy.slice(-Math.min(120, t.dxy.length));
    per[id] = {
      movingPackets: t.dxy.length,
      dxyCm: stats(t.dxy.map((v) => v * 100), 2),
      dyawDeg: stats(t.dyaw.map((v) => v * 180 / Math.PI), 3),
      speedMps: stats(t.dxy.map((v, i) => v / ((t.dTick[i] || 1) / 60)), 3),
      windowTrace_mm: last.map((v, i) => Math.round(v * 1000)),
      windowYawDeg: t.dyaw.slice(-12).map((v) => Number((v * 180 / Math.PI).toFixed(2))),
    };
  }
  return {
    seconds: SECONDS,
    events,
    posePackets: poseAt.length,
    poseHz: Number((poseAt.length / SECONDS).toFixed(2)),
    poseGapMs: stats(gaps, 1),
    poseTickStepHistogram: tickSteps.reduce((a, v) => { a[v] = (a[v] || 0) + 1; return a; }, {}),
    duplicateTickPackets: dupTick,
    aggregateTickStepHistogram: frameTick.slice(1).reduce((a, v, i) => { const d = v - frameTick[i]; a[d] = (a[d] || 0) + 1; return a; }, {}),
    basePoses: per,
  };
}

const health = await (await fetch(`${BASE}/api/health`)).json();
const result = { target: BASE, health: { clock: health.clock, tick: health.tick, dt: health.dt, auto: health.auto, running: health.running, sseClients: health.sseClients }, healthRate: await healthRate(), poseStream: await poseStream() };
console.log(JSON.stringify(result, null, 2));
