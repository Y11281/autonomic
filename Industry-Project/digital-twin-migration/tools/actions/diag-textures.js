(async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    if (window.twin && window.twin.scene && window.twin.rig && window.twin.rig.probe().initialized) break;
    await new Promise(r => setTimeout(r, 500));
  }
  await new Promise(r => setTimeout(r, 4000));
  const bad = [];
  const seen = new Set();
  const checkTex = (tex, where, meshName) => {
    if (!tex || seen.has(tex.uuid + where)) return;
    seen.add(tex.uuid + where);
    const img = tex.image || (tex.source && tex.source.data);
    if (!img || (img.width === 0 && img.height === 0) || (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement && !img.complete)) {
      bad.push({ where, mesh: meshName, uuid: tex.uuid.slice(0, 8), version: tex.version, hasImage: !!img, imgType: img ? (img.constructor && img.constructor.name) : null, name: tex.name || null });
    }
  };
  window.twin.scene.traverse(o => {
    if (!o.material) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'envMap']) {
        if (m[k]) checkTex(m[k], k, o.name || o.userData.linkName || o.type);
      }
    }
  });
  const env = window.twin.scene.environment;
  if (env) checkTex(env, 'scene.environment', 'scene');
  return { badCount: bad.length, bad: bad.slice(0, 40), rigCounts: window.twin.rig.probe().counts };
})()