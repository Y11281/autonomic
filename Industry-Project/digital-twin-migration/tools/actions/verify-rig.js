// 运行时验证 rig-appliers：等加载 → reset 仿真 → 运动窗口内两次采样 probe/counts/gaps + 帧通道
(async () => {
  const t0 = Date.now();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  // 等模型与 rig 初始化完成（rig 懒初始化于首帧 apply）
  let ready = false;
  while (Date.now() - t0 < 80000) {
    const tw = window.twin;
    if (tw && tw.model && tw.rig) {
      const p = tw.rig.probe();
      if (p && Object.keys(p).length > 0) { ready = true; break; }
    }
    await wait(500);
  }
  if (!ready) return JSON.stringify({ ready: false, elapsed: Date.now() - t0 });
  // 重启仿真调度，确保落在运动窗口
  await fetch('/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'reset' }) });
  await wait(6000);
  const slimFrame = async () => {
    const f = await (await fetch('/api/frame')).json();
    const raw = f.raw || {};
    return {
      tick: f.tick, clock: f.clock,
      values: raw.values || {}, conveyorSpeeds: raw.conveyorSpeeds || {},
      lamps: raw.lamps || {}, beams: raw.beamHits || {},
      basePoses: raw.basePoses ? Object.keys(raw.basePoses) : null,
    };
  };
  const sample = async () => ({
    frame: await slimFrame(),
    counts: window.twin.rig.counts,
    gaps: window.twin.rig.gaps,
    enabled: window.twin.rig.enabled,
    probe: window.twin.rig.probe(),
  });
  const s1 = await sample();
  await wait(2000);
  const s2 = await sample();
  // 等链运动窗口（pt_151 speed>0），再采一次验证 chain UV 滚动
  let s3 = null;
  const t1 = Date.now();
  while (Date.now() - t1 < 70000) {
    const f = await (await fetch('/api/frame')).json();
    if ((f.raw?.values?.pt_151?.speed ?? 0) > 0) {
      const a = await sample();
      await wait(1200);
      const b = await sample();
      s3 = { a, b };
      break;
    }
    await wait(400);
  }
  return JSON.stringify({ ready: true, s1, s2, s3 });
})()