// W1c after：walk 就绪 + HUD 仿真钟到 58（与 before 同状态）。
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 240; i++) {
    const t = window.walkTwin;
    const link = document.querySelector('#source-link')?.textContent || '';
    if (t?.model && document.querySelector('#walk-stage canvas') && link.includes('已连接')) {
      let meshes = 0;
      t.model.traverseVisible((n) => { if (n.isMesh) meshes++; });
      const clockText = document.getElementById('wh-clock')?.textContent || '';
      if (meshes > 100 && /58\.\d/.test(clockText)) {
        await wait(2000);
        return JSON.stringify({ ready: true, meshes, clockText });
      }
    }
    await wait(500);
  }
  return JSON.stringify({ ready: false, clockText: document.getElementById('wh-clock')?.textContent || null });
})()