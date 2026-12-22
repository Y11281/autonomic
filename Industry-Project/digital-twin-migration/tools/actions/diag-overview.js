// 诊断：overview 页 window.twin 就绪态（四视图门 waitForFunction 同条件）。
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  let snap = null;
  while (Date.now() - t0 < 30000) {
    const twin = window.twin;
    let meshes = 0;
    if (twin?.model) twin.model.traverseVisible((n) => { if (n.isMesh) meshes++; });
    snap = {
      hasTwin: !!twin,
      hasModel: !!twin?.model,
      meshes,
      liveDescribe: twin?.live?.describe?.().length ?? null,
      hasLastFrameRaw: !!twin?.dashboard?.getLastFrame?.()?.raw,
      frameSchema: twin?.dashboard?.getLastFrame?.()?.schema ?? null,
      poseSeen: twin?.poseProbe ?? null,
    };
    if (snap.hasModel && meshes > 100 && snap.liveDescribe > 0 && snap.hasLastFrameRaw) break;
    await wait(1000);
  }
  return JSON.stringify(snap);
})()