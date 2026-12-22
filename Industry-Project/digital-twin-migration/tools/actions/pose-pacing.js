// 位姿通道节奏探针：独立 EventSource 订阅 /api/stream，统计 pose 与 frame 两种事件的
// 到达间隔（p50/p95/p99）、速率与平均字节数。不依赖页面应用层，纯通道测量。
(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const poseAt = [];
  const frameAt = [];
  let poseBytes = 0;
  const es = new EventSource('/api/stream');
  es.addEventListener('pose', (e) => {
    poseAt.push(performance.now());
    poseBytes += e.data.length;
  });
  es.addEventListener('frame', () => frameAt.push(performance.now()));
  await wait(12000);
  es.close();
  const stats = (xs) => {
    const d = [];
    for (let i = 1; i < xs.length; i++) d.push(xs[i] - xs[i - 1]);
    d.sort((a, b) => a - b);
    const q = (p) => (d.length ? d[Math.min(d.length - 1, Math.floor(p * d.length))] : null);
    const span = xs.length > 1 ? (xs[xs.length - 1] - xs[0]) / 1000 : 0;
    return {
      count: xs.length,
      hz: span > 0 ? Number(((xs.length - 1) / span).toFixed(2)) : 0,
      p50: q(0.5), p95: q(0.95), p99: q(0.99),
      max: d.length ? d[d.length - 1] : null,
    };
  };
  return JSON.stringify({
    pose: stats(poseAt),
    frame: stats(frameAt),
    poseAvgBytes: poseAt.length ? Math.round(poseBytes / poseAt.length) : 0,
  });
})()