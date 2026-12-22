(() => {
  const t = window.twin; if (!t) return { error: 'no twin' };
  if (typeof t.render === 'function') t.render();
  if (t.scene && typeof t.scene.updateMatrixWorld === 'function') t.scene.updateMatrixWorld(true);
  const world = (n) => { n.updateWorldMatrix(true, false); const e = n.matrixWorld.elements; return [e[12], e[13], e[14]].map(x => +x.toFixed(4)); };
  const frame = t.dashboard && t.dashboard.getLastFrame ? t.dashboard.getLastFrame() : null;
  const raw = frame && frame.raw ? frame.raw : null;
  const robot = [];
  const links = [];
  const linkIds = ['pt_2','pt_145','pt_150','pt_151','pt_160','pt_179','pt_192','pt_206','pt_208','pt_209','pt_216','pt_217'];
  for (const pid of linkIds) {
    let partRoot = null;
    if (t.model) t.model.traverse(n => { if (n.userData && n.userData.partId === pid) partRoot = n; });
    if (partRoot) partRoot.traverse(n => { if (n.userData && n.userData.linkName) links.push([pid, n.userData.linkName, world(n), n.getWorldQuaternion(n.quaternion.clone()).toArray().map(x => +x.toFixed(7))]); });
  }
  let root = null;
  if (t.model) t.model.traverse(n => { if (n.userData && n.userData.partId === 'pt_160') root = n; });
  if (root) root.traverse(n => { if (n.userData && n.userData.linkName) robot.push([n.userData.linkName, world(n)]); });
  const agv = {};
  const yawOf = n => { const e = n.matrixWorld.elements; return +Math.atan2(-e[8], e[0]).toFixed(6); };
  if (t.model) t.model.traverse(n => {
    const pid = n.userData && n.userData.partId;
    if (pid !== 'pt_216' && pid !== 'pt_217') return;
    agv[pid] = {
      root: world(n), child: n.children[0] ? world(n.children[0]) : null,
      rootLocal: [n.position.x, n.position.y, n.position.z].map(x => +x.toFixed(4)),
      rootYaw: n.rotation.y, childYaw: n.children[0]?.rotation.y,
      matrix: n.matrix.elements.slice(), matrixWorld: n.matrixWorld.elements.slice(),
      childMatrix: n.children[0]?.matrix.elements.slice(), childMatrixWorld: n.children[0]?.matrixWorld.elements.slice(),
      worldRootYaw: yawOf(n), worldChildYaw: n.children[0] ? yawOf(n.children[0]) : null,
    };
  });
  // 渲染层货物：dt-cargo 组里 InstancedMesh 的实际实例矩阵（不是帧数据），抓 infeed 区 x∈(2,5.6),z∈(-3.2,3.2),y<2.6
  const cargo = [];
  const grp = t.scene.getObjectByName('dt-cargo');
  if (grp) grp.traverse(n => {
    if (!n.isInstancedMesh) return;
    const M = n.instanceMatrix.array;
    for (let i = 0; i < n.count; i++) {
      const x = M[i * 16 + 12], y = M[i * 16 + 13], z = M[i * 16 + 14];
      if (x > 2.0 && x < 5.6 && z > -3.2 && z < 3.2 && y < 2.6) cargo.push([n.name, i, +x.toFixed(4), +y.toFixed(4), +z.toFixed(4)]);
    }
  });
  const sp = raw && raw.conveyorSpeeds ? Object.entries(raw.conveyorSpeeds).filter(([k, s]) => Math.abs(s) > 1e-6) : [];
  return {
    simTime: raw ? +raw.simTime.toFixed(3) : null, count: raw ? raw.count : null,
    robot, agv, links,
    cargoInfeedRendered: cargo.slice(0, 12), cargoInfeedRenderedCount: cargo.length,
    nzSpeeds: sp, joints160: raw && raw.joints ? raw.joints.pt_160 : null,
    liveVerify: t.live ? t.live.verify(frame) : null,
  };
})()