// W1c after：overview 就绪 + 暂停钟 58 对齐 + 保真参数审计（同 before 机位/时钟）。
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  let snap = null;
  while (Date.now() - t0 < 60000) {
    const twin = window.twin;
    let meshes = 0;
    if (twin?.model) twin.model.traverseVisible((n) => { if (n.isMesh) meshes++; });
    const frame = twin?.dashboard?.getLastFrame?.();
    snap = {
      meshes,
      liveDescribe: twin?.live?.describe?.().length ?? null,
      clock: frame?.clock ?? null,
      tick: frame?.tick ?? null,
    };
    if (meshes > 100 && snap.liveDescribe > 0 && frame?.raw && Number(frame.clock) >= 57.9) break;
    await wait(500);
  }
  await wait(2000); // 让冻结阴影与金属 PMREM 完成首渲染
  const r = window.twin?.renderer;
  const scene = window.twin?.scene;
  let envMapped = 0, casters = 0;
  window.twin?.model?.traverseVisible((n) => {
    if (!n.isMesh) return;
    if (n.castShadow) casters++;
    const mats = Array.isArray(n.material) ? n.material : [n.material];
    if (mats.some((m) => m && m.envMap)) envMapped++;
  });
  const cargoFlags = [];
  window.twin?.scene?.traverse((n) => {
    if (n.isMesh && String(n.name).startsWith('dt-cargo-')) cargoFlags.push({ name: n.name, cast: n.castShadow, receive: n.receiveShadow });
  });
  return JSON.stringify({
    ...snap,
    toneMapping: r?.toneMapping ?? null,
    exposure: r?.toneMappingExposure ?? null,
    shadowEnabled: r?.shadowMap?.enabled ?? null,
    shadowType: r?.shadowMap?.type ?? null,
    background: scene?.background?.getHexString?.() ?? null,
    envMapped, casters, cargoFlags,
  });
})()