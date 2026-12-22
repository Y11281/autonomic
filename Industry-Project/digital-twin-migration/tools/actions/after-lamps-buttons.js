(async () => {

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

if (false) window.twin.cargo.setVisible(false);
const probeIds = ["pt_156","pt_157","pt_158","pt_145"];
setCamera([-0.2,0.9,1.4], 1.8, undefined);
const active = r => r.lamps?.pt_156?.cap === true || r.lamps?.pt_145?.red === true || r.lamps?.pt_145?.green === true;
// 等真实帧里目标通道活跃（最多 80s；demo 循环 90s，速度窗口会出现）。
let frame = await getFrame();
const t0 = Date.now();
while (!active(frame) && Date.now() - t0 < 80000) { await sleep(1000); frame = await getFrame(); }
const samples = [];
for (let s = 0; s < 2; s++) {
  if (s > 0) await sleep(2000);
  frame = await getFrame();
  samples.push({ frame, probe: probeIds.map(probePart) });
  window.twin.render();
}
return JSON.stringify({ view: "lamps-buttons", waitedMs: Date.now() - t0, active: active(frame), samples, rig: window.twin.rig ? { counts: window.twin.rig.counts, gaps: window.twin.rig.gaps, parts: window.twin.rig.probe().parts } : null });
})()