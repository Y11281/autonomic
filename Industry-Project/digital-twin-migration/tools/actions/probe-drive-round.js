(async () => {
  const t = window.twin;
  if (!t) return { error: 'no twin' };
  const snap = () => {
    const p = t.rig ? t.rig.probe() : null;
    const agv = {};
    if (t.model) t.model.traverse(n => {
      const pid = n.userData && n.userData.partId;
      if (pid !== 'pt_216' && pid !== 'pt_217') return;
      n.updateWorldMatrix(true, false);
      const e = n.matrixWorld.elements;
      const w = n.children[0];
      agv[pid] = {
        rootLocal: [n.position.x, n.position.y, n.position.z].map(v => +v.toFixed(4)),
        rootRotY: +n.rotation.y.toFixed(4),
        rootWorld: [e[12], e[13], e[14]].map(v => +v.toFixed(4)),
        wrapperLocal: w ? [w.position.x, w.position.y, w.position.z].map(v => +v.toFixed(4)) : null,
        wrapperRotY: w ? +w.rotation.y.toFixed(4) : null,
        wrapperWorld: w ? (() => { w.updateWorldMatrix(true, false); const q = w.matrixWorld.elements; return [q[12], q[13], q[14]].map(v => +v.toFixed(4)); })() : null,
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
      rigCounts: p ? p.counts : null, rigGaps: p ? p.gaps : null,
      rigParts: p && p.parts ? Object.keys(p.parts).length : 0,
      cargo: t.cargo ? t.cargo.summary() : null, cargoVisible: t.cargo ? t.cargo.visible : null,
      agv, spins, scrolls,
      lampsLit: p && p.parts ? Object.entries(p.parts).flatMap(([id, part]) => (part.lamps || []).filter(l => l.on).map(l => id + ':' + l.name)) : [],
    };
  };
  const a = snap();
  await new Promise(r => setTimeout(r, 2500));
  const b = snap();
  return { before: a, after: b };
})()