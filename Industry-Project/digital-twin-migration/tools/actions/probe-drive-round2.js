(async () => {
  const t = window.twin;
  if (!t) return { error: 'no twin' };
  const frame = await (await fetch('/api/frame')).json();
  const raw = frame.raw || {};
  const bp = raw.basePoses || {};
  const speeds = raw.conveyorSpeeds || {};
  const nzSpeeds = Object.entries(speeds).filter(([k, v]) => Math.abs(v) > 1e-6);
  const posSample = raw.positions ? Array.from(raw.positions.slice(0, 24)).map(v => +v.toFixed(4)) : null;
  const snap = () => {
    const p = t.rig ? t.rig.probe() : null;
    const agv = {};
    if (t.model) t.model.traverse(n => {
      const pid = n.userData && n.userData.partId;
      if (pid !== 'pt_216' && pid !== 'pt_217') return;
      n.updateWorldMatrix(true, false);
      const e = n.matrixWorld.elements;
      const w = n.children[0];
      const want = bp[pid];
      const ww = w ? (() => { w.updateWorldMatrix(true, false); const q = w.matrixWorld.elements; return [q[12], q[13], q[14]].map(v => +v.toFixed(4)); })() : null;
      agv[pid] = {
        rootLocal: [n.position.x, n.position.y, n.position.z].map(v => +v.toFixed(4)),
        rootRotY: +n.rotation.y.toFixed(4),
        wrapperLocal: w ? [w.position.x, w.position.y, w.position.z].map(v => +v.toFixed(4)) : null,
        wrapperRotY: w ? +w.rotation.y.toFixed(4) : null,
        wrapperWorld: ww,
        bpWant: want ? { pos: want.pos.map(v => +v.toFixed(4)), yaw: +want.yaw.toFixed(4) } : null,
        // 判定：渲染世界位姿 == 帧 basePoses，且具名根保持 identity（不再 W∘W）
        poseOk: !!(want && ww && Math.abs(ww[0] - want.pos[0]) < 1e-3 && Math.abs(ww[1] - want.pos[1]) < 1e-3 && Math.abs(ww[2] - want.pos[2]) < 1e-3),
        rootIdentity: Math.abs(n.position.x) < 1e-9 && Math.abs(n.position.y) < 1e-9 && Math.abs(n.position.z) < 1e-9 && Math.abs(n.rotation.y) < 1e-9,
      };
    });
    const spins = [];
    const scrolls = [];
    if (p && p.parts) for (const [id, part] of Object.entries(p.parts)) {
      for (const s of part.spins || []) spins.push([id, s.key, s.angle, s.offset]);
      for (const s of part.scrolls || []) scrolls.push([id, s.key, s.offset]);
    }
    return {
      source: t.source, frameAge: t.frameAge,
      rigCounts: p ? p.counts : null,
      cargo: t.cargo ? t.cargo.summary() : null, cargoVisible: t.cargo ? t.cargo.visible : null,
      agv, spins, scrolls,
      lampsLit: p && p.parts ? Object.entries(p.parts).flatMap(([id, part]) => (part.lamps || []).filter(l => l.on).map(l => id + ':' + l.name)) : [],
    };
  };
  const a = snap();
  await new Promise(r => setTimeout(r, 2500));
  const f2 = await (await fetch('/api/frame')).json();
  const r2 = f2.raw || {};
  const posSample2 = r2.positions ? Array.from(r2.positions.slice(0, 24)).map(v => +v.toFixed(4)) : null;
  const b = snap();
  return {
    clock: frame.state ? frame.state.clock : null,
    bp, nzSpeeds: nzSpeeds.slice(0, 12), nzSpeedCount: nzSpeeds.length,
    cargoCount: raw.count ?? null,
    cargoMoved: JSON.stringify(posSample) !== JSON.stringify(posSample2),
    before: a, after: b,
  };
})()