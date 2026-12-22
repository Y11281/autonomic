// 生成 BEFORE 取证 action 文件（供 tools/capture_viewer_cdp.mjs 的 @actionFile 使用）。
// 每个视图：定位相机 → 等待真实帧里目标通道活跃 → 间隔采样两次场景探针 + 帧数据 → 返回 JSON。
// 只读探针，不改任何场景状态；截图由 capture 工具在 action 完成后拍摄。
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('tools/actions', { recursive: true });
const PREFIX = process.argv[2] || 'before-';

const views = [
  { name: 'lamps-stack', center: [2, 2.03, 1.35], radius: 0.9, probe: ['pt_159'],
    active: r => r.lamps?.pt_159 && Object.values(r.lamps.pt_159).some(Boolean) },
  { name: 'lamps-buttons', center: [-0.2, 0.9, 1.4], radius: 1.8, probe: ['pt_156', 'pt_157', 'pt_158', 'pt_145'],
    active: r => r.lamps?.pt_156?.cap === true || r.lamps?.pt_145?.red === true || r.lamps?.pt_145?.green === true },
  { name: 'sensors', center: [2.5, 0.6, -0.4], radius: 1.8, probe: ['pt_152', 'pt_193', 'pt_143'],
    active: r => r.lamps?.pt_152?.led === true || r.lamps?.pt_193?.ossd === true || r.lamps?.pt_143?.scan === true },
  { name: 'conveyor', center: [3.7, 1, -6.8], radius: 2.6, probe: ['pt_207', 'pt_209', 'pt_208'],
    active: r => (r.values?.pt_207?.speed > 0) || (r.values?.pt_209?.rollerSpeed > 0) },
  { name: 'chain', center: [3.7, 0.97, -1.1], radius: 2.2, probe: ['pt_151', 'pt_179', 'pt_2'],
    active: r => (r.values?.pt_151?.speed > 0) || (r.values?.pt_179?.speed > 0) || (r.values?.pt_207?.speed > 0) },
  { name: 'roller-close', center: [3.7, 1.05, -5.3], dist: 1.3, hideCargo: true, probe: ['pt_207'],
    active: r => (r.values?.pt_207?.speed > 0) },
  { name: 'chain-close', center: [3.71, 1.05, 0.04], dist: 1.7, gap: 700, hideCargo: true, probe: ['pt_151', 'pt_179'],
    active: r => (r.values?.pt_151?.speed > 0) || (r.values?.pt_179?.speed > 0) },
];

const shared = `
const round = (v, p = 5) => typeof v === 'number' ? Math.round(v * 10 ** p) / 10 ** p : v;
const arr = a => a ? Array.from(a).map(x => round(x)) : null;
const sleep = ms => new Promise(r => setTimeout(r, ms));
function findRoot(partId) {
  let found = null;
  window.twin.model.traverse(n => { if (!found && n.userData && n.userData.partId === partId) found = n; });
  return found;
}
function probePart(partId) {
  const root = findRoot(partId);
  if (!root) return { partId, missing: true };
  const meshes = [];
  root.traverse(n => {
    if (!n.isMesh) return;
    const m = Array.isArray(n.material) ? n.material[0] : n.material;
    const rec = {
      name: n.name || '', v: n.geometry.attributes.position ? n.geometry.attributes.position.count : 0,
      c: arr(m.color && m.color.toArray()), e: arr(m.emissive && m.emissive.toArray()),
      ei: round(m.emissiveIntensity), op: round(m.opacity),
      off: m.map ? [round(m.map.offset.x), round(m.map.offset.y)] : null,
      glow: n.geometry.attributes.lampGlow ? 1 : 0,
    };
    if (n.isInstancedMesh) {
      rec.count = n.count;
      const e = n.instanceMatrix.array;
      rec.m0 = Array.from(e.slice(0, 16)).map(x => round(x));
      rec.ic = n.instanceColor ? Array.from(n.instanceColor.array.slice(0, 6)).map(x => round(x)) : null;
    }
    meshes.push(rec);
  });
  return { partId, meshes };
}
async function getFrame() {
  const f = await fetch('/api/frame').then(r => r.json());
  const raw = f.raw || {};
  const beams = {};
  for (const [pid, lanes] of Object.entries(raw.beamHits || {})) {
    const entries = Object.entries(lanes || {});
    beams[pid] = { lanes: entries.length, hits: entries.filter(([, b]) => b && b.hit).length,
      d0: entries[0] && entries[0][1] ? round(entries[0][1].distance) : null };
  }
  return { tick: f.tick, clock: f.clock, values: raw.values, conveyorSpeeds: raw.conveyorSpeeds, lamps: raw.lamps, beams };
}
function setCamera(center, radius, fixedDist) {
  const t = window.twin;
  const c = { x: center[0], y: center[1], z: center[2] };
  const d = Math.sqrt(1 + 0.36 + 1);
  const dist = fixedDist || Math.max(radius * 2.4, 1.2);
  t.camera.position.set(c.x + dist / d, c.y + 0.6 * dist / d, c.z + dist / d);
  t.controls.target.set(c.x, c.y, c.z);
  t.camera.lookAt(c.x, c.y, c.z);
  t.controls.update();
  t.render();
}
`;

for (const view of views) {
  const body = `(async () => {
${shared}
if (${view.hideCargo ? 'true' : 'false'}) window.twin.cargo.setVisible(false);
const probeIds = ${JSON.stringify(view.probe)};
setCamera(${JSON.stringify(view.center)}, ${view.radius ?? 0}, ${view.dist ?? 'undefined'});
const active = ${view.active.toString()};
// 等真实帧里目标通道活跃（最多 80s；demo 循环 90s，速度窗口会出现）。
let frame = await getFrame();
const t0 = Date.now();
while (!active(frame) && Date.now() - t0 < 80000) { await sleep(1000); frame = await getFrame(); }
const samples = [];
for (let s = 0; s < 2; s++) {
  if (s > 0) await sleep(${view.gap ?? 2000});
  frame = await getFrame();
  samples.push({ frame, probe: probeIds.map(probePart) });
  window.twin.render();
}
return JSON.stringify({ view: ${JSON.stringify(view.name)}, waitedMs: Date.now() - t0, active: active(frame), samples, rig: window.twin.rig ? { counts: window.twin.rig.counts, gaps: window.twin.rig.gaps, parts: window.twin.rig.probe().parts } : null });
})()`;
  writeFileSync(`tools/actions/${PREFIX}${view.name}.js`, body, 'utf-8');
  console.log('wrote tools/actions/' + PREFIX + view.name + '.js');
}