(() => {
  const h = window.__dt; if (!h || !h.view) return { error: 'no 引擎' };
  const raw = h.sim.frameWire || null;
  const v = h.view;
  const world = (n) => { n.updateWorldMatrix(true, false); const e = n.matrixWorld.elements; return [e[12], e[13], e[14]].map(x => +x.toFixed(4)); };
  const robot = [];
  const en = v.entries.get('pt_160');
  if (en && en.visual && en.visual.object) en.visual.object.traverse(n => { if (n.userData && n.userData.linkName) robot.push([n.userData.linkName, world(n)]); });
  const agv = {};
  for (const id of ['pt_216', 'pt_217']) {
    const e2 = v.entries.get(id); const o = e2 && e2.visual && e2.visual.object;
    if (o) agv[id] = { root: world(o), child: o.children[0] ? world(o.children[0]) : null, rootLocal: [o.position.x, o.position.y, o.position.z].map(x => +x.toFixed(4)) };
  }
  const cargo = [];
  if (raw && raw.positions) for (let i = 0; i < (raw.count || 0); i++) {
    const x = raw.positions[i * 3], y = raw.positions[i * 3 + 1], z = raw.positions[i * 3 + 2];
    if (x > 2.0 && x < 5.6 && z > -3.2 && z < 3.2 && y < 2.6) cargo.push([raw.kinds ? raw.kinds[i] : 0, i, +x.toFixed(4), +y.toFixed(4), +z.toFixed(4)]);
  }
  const sp = raw && raw.conveyorSpeeds ? Object.entries(raw.conveyorSpeeds).filter(([k, s]) => Math.abs(s) > 1e-6) : [];
  return { simTime: raw ? +raw.simTime.toFixed(3) : null, count: raw ? raw.count : null, robot, agv, cargoInfeed: cargo.slice(0, 12), cargoInfeedCount: cargo.length, nzSpeeds: sp, joints160: raw && raw.joints ? raw.joints.pt_160 : null };
})()