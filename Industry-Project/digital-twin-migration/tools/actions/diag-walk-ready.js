(async () => {
  for (let i = 0; i < 120; i++) {
    const t = window.walkTwin;
    const link = document.querySelector('#source-link')?.textContent || '';
    if (t?.model && document.querySelector('canvas') && link.includes('已连接')) {
      let meshes = 0;
      t.model.traverseVisible(n => { if (n.isMesh) meshes++; });
      if (meshes > 100) return JSON.stringify({ ready: true, meshes, clock: t.dashboard?.getLastFrame?.()?.clock ?? null });
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return JSON.stringify({ ready: false });
})()