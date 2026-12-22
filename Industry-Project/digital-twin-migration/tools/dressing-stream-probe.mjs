// 短时、零浏览器探针：量 dressings（裹膜盒）与 beamHits（传感命中距离）在位姿通道里的陈旧度。
// 地面真值 = /api/frame（4 Hz 聚合帧，逐字带全量）；被测 = SSE event: pose 经客户端同款合并后
// 实际交给渲染层的字段。陈旧度 = 同一时刻"真值膜面高度 − 客户端手里的高度"。
// 用法：node tools/dressing-stream-probe.mjs [base] [秒数]
const BASE = process.argv[2] || 'http://127.0.0.1:4174';
const SECONDS = Number(process.argv[3] || 20);

// 与 sim/twin-source.ts 同口径的客户端缓存合并，照搬才能测出页面真正看到什么。
const cache = { static: null, staticSig: '', dressings: [], beamHits: {} };
function mergeClient(raw) {
  if (typeof raw.staticSig === 'string' && raw.staticSig !== cache.staticSig) {
    cache.staticSig = raw.staticSig;
    cache.static = { halfExtents: raw.halfExtents, colors: raw.colors, kinds: raw.kinds, ids: raw.ids };
  }
  if (Array.isArray(raw.dressings)) cache.dressings = raw.dressings;
  if (raw.beamHits && typeof raw.beamHits === 'object') cache.beamHits = raw.beamHits;
  return { ...(cache.static ?? {}), dressings: cache.dressings, beamHits: cache.beamHits };
}

// 膜面指纹：每条裹膜按 anchor 排序后的顶面高度（mm）；另记 web 薄片端点是否随之更新。
function filmTops(dressings) {
  const out = [];
  for (const d of dressings ?? []) {
    if (d?.id !== 'film') continue;
    out.push(`${Number(d.anchor)}:${(Number(d.max?.[1]) * 1000).toFixed(0)}`);
  }
  return out.sort().join(',');
}
function webTops(dressings) {
  const out = [];
  for (const d of dressings ?? []) {
    if (!d?.web) continue;
    out.push(`${Number(d.anchor)}:${(Number(d.web.y1) * 1000).toFixed(0)}:${(Number(d.web.from[0]) * 100).toFixed(1)}_${(Number(d.web.to[0]) * 100).toFixed(1)}`);
  }
  return out.sort().join(',');
}
function beamFingerprint(beamHits) {
  const out = [];
  for (const [part, links] of Object.entries(beamHits ?? {})) {
    for (const [link, v] of Object.entries(links ?? {})) {
      out.push(`${part}.${link}:${v?.hit ? 1 : 0}:${(Number(v?.distance) * 1000).toFixed(0)}`);
    }
  }
  return out.sort().join('|');
}

const t0 = Date.now();
const rows = [];
let posePackets = 0;
let poseWithDress = 0;
let poseWithBeam = 0;
let lastClient = { film: '', web: '', beam: '' };

const res = await fetch(`${BASE}/api/stream`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';

async function sampleTruth() {
  const f = await (await fetch(`${BASE}/api/frame`)).json();
  const raw = f.raw ?? {};
  return { at: Date.now() - t0, tick: f.tick ?? raw.tick ?? null, film: filmTops(raw.dressings), web: webTops(raw.dressings), beam: beamFingerprint(raw.beamHits) };
}

(async () => {
  while (Date.now() - t0 < SECONDS * 1000) {
    // 聚合帧按 200 ms 采样地面真值；SSE 读的是页面真正收到的字节
    const truth = await sampleTruth();
    rows.push({ ...truth, clientFilm: lastClient.film, clientWeb: lastClient.web, clientBeam: lastClient.beam });
    await new Promise((r) => setTimeout(r, 200));
  }
  reader.cancel().catch(() => {});
})();

(async () => {
  while (Date.now() - t0 < SECONDS * 1000 + 500) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      if (!/^event: pose$/m.test(chunk)) continue;
      const m = /^data: (.+)$/m.exec(chunk);
      if (!m) continue;
      let pose;
      try { pose = JSON.parse(m[1]); } catch { continue; }
      posePackets++;
      const raw = pose.raw ?? {};
      if (Array.isArray(raw.dressings)) poseWithDress++;
      if (raw.beamHits && typeof raw.beamHits === 'object') poseWithBeam++;
      const merged = mergeClient(raw);
      lastClient = { film: filmTops(merged.dressings), web: webTops(merged.dressings), beam: beamFingerprint(merged.beamHits) };
    }
  }
})();

await new Promise((r) => setTimeout(r, SECONDS * 1000 + 600));

// 陈旧度：真值指纹与客户端指纹不一致的样本里，膜面顶高差的最大值（mm）。
let filmStaleSamples = 0;
let filmMaxLagMm = 0;
let beamStaleSamples = 0;
let beamMaxLagMm = 0;
let filmChangeEvents = 0;
let lastTruthFilm = '';
for (const r of rows) {
  if (r.film && r.film !== lastTruthFilm) filmChangeEvents++;
  lastTruthFilm = r.film;
  if (r.film && r.film !== r.clientFilm) {
    filmStaleSamples++;
    const a = Object.fromEntries(r.film.split(',').map((s) => s.split(':')));
    const b = Object.fromEntries((r.clientFilm || '').split(',').map((s) => s.split(':')));
    for (const k of Object.keys(a)) if (b[k] !== undefined) filmMaxLagMm = Math.max(filmMaxLagMm, Math.abs(Number(a[k]) - Number(b[k])));
  }
  if (r.beam && r.beam !== r.clientBeam) {
    beamStaleSamples++;
    const a = Object.fromEntries(r.beam.split('|').map((s) => { const i = s.lastIndexOf(':'); return [s.slice(0, i), s.slice(i + 1)]; }));
    const b = Object.fromEntries((r.clientBeam || '').split('|').map((s) => { const i = s.lastIndexOf(':'); return [s.slice(0, i), s.slice(i + 1)]; }));
    for (const k of Object.keys(a)) {
      if (b[k] === undefined) continue;
      const av = a[k].split(':')[1], bv = b[k].split(':')[1];
      if (av !== undefined && bv !== undefined) beamMaxLagMm = Math.max(beamMaxLagMm, Math.abs(Number(av) - Number(bv)));
    }
  }
}
console.log(JSON.stringify({
  seconds: SECONDS,
  truthSamples: rows.length,
  posePackets,
  packetsCarryingDressings: poseWithDress,
  packetsCarryingBeamHits: poseWithBeam,
  truthFilmChangeEvents: filmChangeEvents,
  staleFilmSamples: filmStaleSamples,
  staleBeamSamples: beamStaleSamples,
  maxFilmTopLagMm: filmMaxLagMm,
  maxBeamDistanceLagMm: beamMaxLagMm,
  sampleFilms: rows.filter((r) => r.film).slice(-3).map((r) => ({ at: r.at, truth: r.film.slice(0, 120), client: r.clientFilm.slice(0, 120) })),
}, null, 2));
